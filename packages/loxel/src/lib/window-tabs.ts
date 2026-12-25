/**
 * The window's answer to `loxel tabs` (`tabs_request`): the tabs of a worktree and how their groups
 * are arranged, from the layout on screen, or for another worktree the one the window would show.
 * See docs/TERMINALS.md#listing-tabs.
 */
import { Orientation, type SerializedDockview } from "dockview-react";

import { terminalPanelId } from "@/api/running-terminals-model";
import type { LayoutNode, WindowTab, WindowTabs } from "@/api/tabs-model";
import type { WorktreeRef } from "@/api/worktree-ref";
import { layoutSnapshot } from "@/components/dockview/layout-snapshot";
import { isOuterSwapping, savedLayout } from "@/components/dockview/PersistedLayout";
import { getDisplayFilename } from "@/lib/detached-path";
import { isRecord } from "@/lib/is-record";
import { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";
import { filePanelType } from "@/lib/open-file";
import { layoutKeyOf } from "@/store/active-worktree";
import { type CenterPanelType, getCenterPanelDefByType } from "@/store/panel-config";
import { getCenterApi, getCenterApiLayoutKey } from "@/store/tools-bar";
import { type PendingOpen, getWorktreeUI } from "@/store/worktree-ui";

type GridNode = SerializedDockview["grid"]["root"];
type Group = Exclude<GridNode["data"], GridNode[]>;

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

/** A group's id outside dockview, whose bare numbers would pass for anything. */
const groupId = (id: string) => `g${id}`;

/**
 * How the groups under a grid node are arranged, or null for a node with none. Splits alternate:
 * the parts of a side by side split are stacked in turn. Dockview keeps a split with a single part
 * where a neighbour closed; that part takes its place.
 */
function arrangement({ data }: GridNode, sideBySide: boolean): LayoutNode | null {
  if (!Array.isArray(data)) return { group: groupId(data.id) };
  const arrange = sideBySide ? "left-to-right" : "top-to-bottom";
  const children = data.flatMap((part) => {
    const node = arrangement(part, !sideBySide);
    if (node === null) return [];
    return "arrange" in node && node.arrange === arrange ? node.children : [node];
  });
  return children.length > 1 ? { arrange, children } : (children[0] ?? null);
}

function gridGroups({ data }: GridNode): Group[] {
  return Array.isArray(data) ? data.flatMap(gridGroups) : [data];
}

/** The groups floating over the grid or in a popout window, which holds one or a grid of them. */
function detachedGroups({ floatingGroups = [], popoutGroups = [] }: SerializedDockview): Group[] {
  return [...floatingGroups, ...popoutGroups].flatMap((window) => [
    ...(window.data ? [window.data] : []),
    ...(window.grid ? gridGroups(window.grid.root) : []),
  ]);
}

/** A panel's tab, or none for an incognito one, or a type Loxel no longer has. */
function panelTab(layout: SerializedDockview, group: Group, id: string): WindowTab[] {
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
      group: groupId(group.id),
      ...(typeof filePath === "string" ? { filePath } : {}),
      ...(component === "browser" ? { url: typeof url === "string" ? url : "" } : {}),
      ...(typeof terminalId === "string" ? { terminalId } : {}),
    },
  ];
}

/** The tab an open waiting for its worktree to be shown will get, with the id it will have. */
function waitingTab(open: PendingOpen): WindowTab[] {
  const place = { active: false, visible: false, group: null };
  switch (open.kind) {
    case "terminal": {
      const { terminalId, title = "Terminal" } = open.terminal;
      return [
        { id: terminalPanelId(terminalId), ...PUBLIC_TYPES.terminal, title, ...place, terminalId },
      ];
    }
    case "file": {
      const type = filePanelType(open.path);
      const { idPrefix } = getCenterPanelDefByType(type)!;
      const title = getDisplayFilename(open.path);
      const id = `${idPrefix}${open.path}`;
      return [{ id, ...PUBLIC_TYPES[type], title, ...place, filePath: open.path }];
    }
    case "url": {
      if (open.incognito || !open.panelId) return [];
      const { panelId: id, url } = open;
      return [{ id, ...PUBLIC_TYPES.browser, title: "Browser", ...place, url }];
    }
    // A link's tab, listed already if it is open.
    case "tab":
      return [];
    default: {
      const _exhaustive: never = open;
      throw new Error(`Unknown pending open: ${String(_exhaustive)}`);
    }
  }
}

/** The tabs of `worktree` in this window. */
export async function windowTabs(worktree: WorktreeRef): Promise<WindowTabs> {
  const key = layoutKeyOf(worktree);
  const center = getCenterApiLayoutKey() === key && !isOuterSwapping() ? getCenterApi() : null;
  const layout = center
    ? layoutSnapshot(center)
    : await savedLayout(CENTER_LAYOUT_SCOPE, key, CENTER_LAYOUT_VERSION);
  const maximized = center?.groups.find((group) => group.api.isMaximized());
  const floating = layout ? detachedGroups(layout) : [];
  const tabs = layout
    ? [...gridGroups(layout.grid.root), ...floating].flatMap((group) =>
        group.views.flatMap((id) => panelTab(layout, group, id)),
      )
    : [];
  // A file already open is only focused or moved, and one opened twice gets one tab.
  const byId = new Map(tabs.map((tab) => [tab.id, tab]));
  for (const tab of getWorktreeUI(worktree).getState().pendingOpens.flatMap(waitingTab)) {
    if (!byId.has(tab.id)) byId.set(tab.id, tab);
  }
  return {
    shown: center !== null,
    maximized: maximized ? groupId(maximized.id) : null,
    layout:
      layout && arrangement(layout.grid.root, layout.grid.orientation !== Orientation.VERTICAL),
    ...(floating.length > 0 ? { floating: floating.map((group) => groupId(group.id)) } : {}),
    tabs: [...byId.values()],
  };
}
