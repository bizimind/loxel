/**
 * The window's answer to `loxel tabs` (`tabs_request`): the tabs of a worktree and how their groups
 * are arranged, from the layout on screen, or for another worktree the one the window would show.
 * See docs/TERMINALS.md#listing-tabs.
 */
import { Orientation, type SerializedDockview } from "dockview-react";

import type { LayoutNode, WindowTab, WindowTabs } from "@/api/tabs-model";
import type { ListedTab } from "@/api/window-tabs-model";
import { type ServerId, type WorktreeRef, worktreeRef } from "@/api/worktree-ref";
import { detachedGroups, gridGroups, type SavedGroup } from "@/components/dockview/group-ids";
import { layoutSnapshot } from "@/components/dockview/layout-snapshot";
import { isOuterSwapping, savedLayout } from "@/components/dockview/PersistedLayout";
import { isRecord } from "@/lib/is-record";
import { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";
import { layoutKeyOf } from "@/store/active-worktree";
import type { CenterPanelType } from "@/store/panel-config";
import { getCenterApi, getCenterApiLayoutKey } from "@/store/tools-bar";

type GridNode = SerializedDockview["grid"]["root"];

/**
 * What callers see of each panel type (its dockview component): the kind of panel, and apart from it
 * what the panel shows. Scripts depend on these names, so renaming a component must not change them.
 */
const PUBLIC_TYPES: Record<
  CenterPanelType | "virtualDocument",
  Pick<WindowTab, "type" | "source">
> = {
  terminal: { type: "terminal" },
  browser: { type: "browser" },
  codeEditor: { type: "code-editor", source: "file" },
  virtualDocument: { type: "code-editor", source: "virtual" },
  editor: { type: "markdown-editor" },
  excalidraw: { type: "drawing" },
  media: { type: "media" },
  diff: { type: "diff", source: "git" },
  patchDiff: { type: "diff", source: "patch" },
  compare: { type: "diff", source: "files" },
  localDb: { type: "database" },
};

function isPanelType(component: string | undefined): component is keyof typeof PUBLIC_TYPES {
  return component !== undefined && Object.hasOwn(PUBLIC_TYPES, component);
}

/**
 * How the groups under a grid node are arranged, or null for a node with none. Splits alternate:
 * the parts of a side by side split are stacked in turn. Dockview keeps a split with a single part
 * where a neighbour closed; that part takes its place.
 */
function arrangement({ data }: GridNode, sideBySide: boolean): LayoutNode | null {
  if (!Array.isArray(data)) return { group: data.id };
  const arrange = sideBySide ? "left-to-right" : "top-to-bottom";
  const children = data.flatMap((part) => {
    const node = arrangement(part, !sideBySide);
    if (node === null) return [];
    return "arrange" in node && node.arrange === arrange ? node.children : [node];
  });
  return children.length > 1 ? { arrange, children } : (children[0] ?? null);
}

/** A panel's tab, or none for an incognito one, or a type Loxel no longer has. */
function panelTab(layout: SerializedDockview, group: SavedGroup, id: string): WindowTab[] {
  const panel = layout.panels[id];
  const component = panel?.contentComponent;
  if (!panel || !isPanelType(component)) return [];
  const params = isRecord(panel.params) ? panel.params : {};
  if (params.incognito) return [];
  const { filePath, url, terminalId } = params;
  const visible = group.activeView === id;
  return [
    {
      id,
      ...PUBLIC_TYPES[component],
      title: panel.title ?? "",
      active: visible && group.id === layout.activeGroup,
      visible,
      group: group.id,
      ...(typeof filePath === "string" ? { filePath } : {}),
      ...(component === "browser" ? { url: typeof url === "string" ? url : "" } : {}),
      ...(typeof terminalId === "string" ? { terminalId } : {}),
    },
  ];
}

/** The layout of `worktree` in this window, and its editor area if it is on screen. */
async function windowLayout(worktree: WorktreeRef | null) {
  const key = layoutKeyOf(worktree);
  const center = getCenterApiLayoutKey() === key && !isOuterSwapping() ? getCenterApi() : null;
  const layout = center
    ? layoutSnapshot(center)
    : await savedLayout(CENTER_LAYOUT_SCOPE, key, CENTER_LAYOUT_VERSION);
  return { center, layout };
}

const layoutTabs = (layout: SerializedDockview): WindowTab[] =>
  [...gridGroups(layout.grid.root), ...detachedGroups(layout)].flatMap((group) =>
    group.views.flatMap((id) => panelTab(layout, group, id)),
  );

/** The tabs of `worktree` in this window, or of Home for null. */
export async function windowTabs(worktree: WorktreeRef | null): Promise<WindowTabs> {
  const { center, layout } = await windowLayout(worktree);
  const maximized = center?.groups.find((group) => group.api.isMaximized());
  const floating = layout ? detachedGroups(layout) : [];
  return {
    shown: center !== null,
    maximized: maximized?.id ?? null,
    layout:
      layout && arrangement(layout.grid.root, layout.grid.orientation !== Orientation.VERTICAL),
    ...(floating.length > 0 ? { floating: floating.map((group) => group.id) } : {}),
    tabs: layout ? layoutTabs(layout) : [],
  };
}

/** How many layouts are read at once, so that other requests of the window are not held up. */
const LAYOUTS_AT_ONCE = 4;

/**
 * This window's tabs in Home and in `worktrees`, for the Resource Monitor. They have their favicons,
 * which `windowTabs` leaves out: scripts read its answer, and a favicon can be a long `data:` URL.
 */
export async function allWindowTabs(
  server: ServerId,
  worktrees: readonly string[],
): Promise<ListedTab[]> {
  const waiting: (string | null)[] = [null, ...worktrees];
  const found: ListedTab[] = [];
  const readNext = async (): Promise<void> => {
    for (let path = waiting.shift(); path !== undefined; path = waiting.shift()) {
      found.push(...(await listedTabs(server, path)));
    }
  };
  await Promise.all(Array.from({ length: LAYOUTS_AT_ONCE }, readNext));
  return found;
}

async function listedTabs(server: ServerId, worktreePath: string | null): Promise<ListedTab[]> {
  const worktree = worktreePath === null ? null : worktreeRef(server, worktreePath);
  const { layout } = await windowLayout(worktree);
  if (!layout) return [];
  return layoutTabs(layout).map(({ id, title, type, filePath, terminalId, url }) => {
    const params = layout.panels[id]?.params;
    const faviconUrl = isRecord(params) ? params.faviconUrl : undefined;
    return {
      ...{ worktreePath, id, title, type, filePath, terminalId, url },
      ...(typeof faviconUrl === "string" ? { faviconUrl } : {}),
    };
  });
}
