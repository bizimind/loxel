/**
 * The tabs open in a worktree (`loxel tabs --json`), read from the layouts the windows save, so a
 * worktree no window shows is listed too. See docs/TERMINALS.md#the-loxel-cli.
 */
import { z } from "zod";

import { type ServerNotification, isPanelSource } from "@/api/notification-model";
import { type RunningTerminal, terminalPanelId } from "@/api/running-terminals-model";
import type { LayoutNode, WorktreeTab, WorktreeTabs } from "@/api/tabs-model";
import { CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";
import type { CenterPanelType } from "@/store/panel-config";

import type { SavedLayout } from "./store-db";

const GroupSchema = z.object({
  id: z.string(),
  views: z.array(z.string()),
  activeView: z.string().optional(),
});
type Group = z.infer<typeof GroupSchema>;

/** A dockview grid node: a branch of nodes, or a leaf holding a group. */
interface GridNode {
  data: GridNode[] | Group;
}
const GridNodeSchema: z.ZodType<GridNode> = z.object({
  data: z.union([z.array(z.lazy(() => GridNodeSchema)), GroupSchema]),
});
const GridSchema = z.object({
  root: GridNodeSchema,
  /** How the root's parts sit: side by side, or stacked. */
  orientation: z.enum(["HORIZONTAL", "VERTICAL"]).optional(),
});

/** A floating or popout window: one group in `data`, or several in a nested `grid`. */
const DetachedWindowSchema = z.object({
  data: GroupSchema.optional(),
  grid: GridSchema.optional(),
});

/** A param read if it is a string: an odd one costs its panel that field, not the whole list. */
const StringParam = z.string().optional().catch(undefined);
const PanelSchema = z.object({
  contentComponent: z.string(),
  title: StringParam,
  params: z
    .object({
      filePath: StringParam,
      url: StringParam,
      terminalId: StringParam,
      incognito: z.unknown().optional(),
    })
    .optional(),
});

/** The parts read of a center layout's row, a `PersistedLayout` with dockview's `toJSON()`. */
const LayoutRowSchema = z.object({
  version: z.literal(CENTER_LAYOUT_VERSION),
  data: z.object({
    grid: GridSchema,
    panels: z.record(z.string(), PanelSchema),
    activeGroup: z.string().optional(),
    floatingGroups: z.array(DetachedWindowSchema).optional(),
    popoutGroups: z.array(DetachedWindowSchema).optional(),
  }),
  maximizedGroup: StringParam,
});
type LayoutRow = z.infer<typeof LayoutRowSchema>;
type Layout = LayoutRow["data"];

/** The layout a row holds, or null for one a window would not restore either. */
function parseRow(value: string): LayoutRow | null {
  try {
    return LayoutRowSchema.safeParse(JSON.parse(value)).data ?? null;
  } catch {
    return null;
  }
}

function gridGroups({ data }: GridNode): Group[] {
  return Array.isArray(data) ? data.flatMap(gridGroups) : [data];
}

function detachedGroups({ floatingGroups = [], popoutGroups = [] }: Layout): Group[] {
  return [...floatingGroups, ...popoutGroups].flatMap((window) => [
    ...(window.data ? [window.data] : []),
    ...(window.grid ? gridGroups(window.grid.root) : []),
  ]);
}

/**
 * What callers see of each panel type (its dockview component): the kind of panel, and apart from it
 * what the panel shows. Scripts depend on these names, so renaming a component must not change them.
 */
const PUBLIC_TYPES: Record<
  CenterPanelType | "virtualDocument",
  Pick<WorktreeTab, "type" | "source">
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

function isPanelType(component: string): component is keyof typeof PUBLIC_TYPES {
  return Object.hasOwn(PUBLIC_TYPES, component);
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

interface WorktreeTabsInput {
  worktree: string;
  /** The worktree's saved layouts, in the order to fall back on (`listSavedLayouts`). */
  layouts: readonly SavedLayout[];
  /** The windows whose layout to prefer, first choice first. */
  preferredWindows: readonly string[];
  /** Every terminal the server runs. */
  terminals: readonly RunningTerminal[];
  notifications: readonly ServerNotification[];
  /** Whether a window shows the worktree now. */
  isShownIn: (windowId: string) => boolean;
}

/**
 * The tabs of one window's layout of the worktree, in layout order, and how their groups are arranged: a preferred window's, else the
 * first of `layouts`. Incognito tabs are left out. Running terminals `loxel terminal` started for the
 * worktree that are in no layout come last: the window that got them creates their tabs, with the
 * ids given here, when it next shows the worktree. One a panel started is never among them: a
 * restarted terminal's panel keeps its old id, and names the new terminal only once it is saved.
 */
export function worktreeTabs({
  worktree,
  layouts,
  preferredWindows,
  terminals,
  notifications,
  isShownIn,
}: WorktreeTabsInput): WorktreeTabs {
  const parsed = layouts.flatMap(({ windowId, value }) => {
    const row = parseRow(value);
    return row ? [{ windowId, layout: row.data, maximizedGroup: row.maximizedGroup }] : [];
  });
  const preferred = preferredWindows.flatMap((id) => parsed.filter((l) => l.windowId === id));
  const chosen = preferred[0] ?? parsed[0];

  const running = new Set(terminals.map((terminal) => terminal.id));
  const notified = new Set(
    notifications.flatMap(({ source }) => (isPanelSource(source) ? [source.panelId] : [])),
  );
  const terminalStatus = (terminalId: string) => ({
    running: running.has(terminalId),
    unread: notified.has(terminalId),
  });

  const tabsOf = (layout: Layout): WorktreeTab[] =>
    [...gridGroups(layout.grid.root), ...detachedGroups(layout)].flatMap((group) =>
      group.views.flatMap((id): WorktreeTab[] => {
        const panel = layout.panels[id];
        if (!panel || panel.params?.incognito) return [];
        const { contentComponent: component, title = "", params } = panel;
        // Saved by a version that had it: a window drops it when it restores the layout.
        if (!isPanelType(component)) return [];
        const visible = group.activeView === id;
        return [
          {
            id,
            ...PUBLIC_TYPES[component],
            title,
            active: visible && group.id === layout.activeGroup,
            visible,
            group: groupId(group.id),
            ...(params?.filePath === undefined ? {} : { filePath: params.filePath }),
            ...(component === "browser"
              ? { url: params?.url ?? "", unread: notified.has(id) }
              : {}),
            ...(params?.terminalId === undefined ? {} : terminalStatus(params.terminalId)),
          },
        ];
      }),
    );

  const placed = new Set(
    parsed.flatMap(({ layout }) =>
      Object.values(layout.panels).flatMap((panel) => panel.params?.terminalId ?? []),
    ),
  );
  const waiting = terminals.flatMap(({ id, title, worktreePath }): WorktreeTab[] => {
    if (title === undefined || worktreePath !== worktree || placed.has(id)) return [];
    return [
      {
        id: terminalPanelId(id),
        type: "terminal",
        title,
        active: false,
        visible: false,
        group: null,
        ...terminalStatus(id),
      },
    ];
  });

  if (!chosen) {
    const nothing = { windowId: null, shown: false, maximized: null };
    return { worktree, ...nothing, layout: null, tabs: waiting };
  }
  const { windowId, layout, maximizedGroup } = chosen;
  const shown = windowId !== null && isShownIn(windowId);
  const floating = detachedGroups(layout).map((group) => groupId(group.id));
  return {
    worktree,
    windowId,
    shown,
    // The state ends when the window leaves the worktree.
    maximized: shown && maximizedGroup !== undefined ? groupId(maximizedGroup) : null,
    layout: arrangement(layout.grid.root, layout.grid.orientation !== "VERTICAL"),
    ...(floating.length > 0 ? { floating } : {}),
    tabs: [...tabsOf(layout), ...waiting],
  };
}
