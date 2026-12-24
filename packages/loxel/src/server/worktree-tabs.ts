/**
 * The tabs open in a worktree (`loxel tabs --json`), read from the layouts the windows save, so a
 * worktree no window shows is listed too. See docs/TERMINALS.md#the-loxel-cli.
 */
import { z } from "zod";

import { type ServerNotification, isPanelSource } from "@/api/notification-model";
import { type RunningTerminal, terminalPanelId } from "@/api/running-terminals-model";
import type { WorktreeTab, WorktreeTabs } from "@/api/tabs-model";
import { CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";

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
const GridSchema = z.object({ root: GridNodeSchema });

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

/** The parts read of a center layout's row: `{ version, data }` with dockview's `toJSON()`. */
const LayoutRowSchema = z.object({
  version: z.literal(CENTER_LAYOUT_VERSION),
  data: z.object({
    grid: GridSchema,
    panels: z.record(z.string(), PanelSchema),
    activeGroup: z.string().optional(),
    floatingGroups: z.array(DetachedWindowSchema).optional(),
    popoutGroups: z.array(DetachedWindowSchema).optional(),
  }),
});
type Layout = z.infer<typeof LayoutRowSchema>["data"];

/** The layout a row holds, or null for one a window would not restore either. */
function parseLayout(value: string): Layout | null {
  try {
    return LayoutRowSchema.safeParse(JSON.parse(value)).data?.data ?? null;
  } catch {
    return null;
  }
}

function gridGroups({ data }: GridNode): Group[] {
  return Array.isArray(data) ? data.flatMap(gridGroups) : [data];
}

function layoutGroups({ grid, floatingGroups = [], popoutGroups = [] }: Layout): Group[] {
  const detached = [...floatingGroups, ...popoutGroups].flatMap((window) => [
    ...(window.data ? [window.data] : []),
    ...(window.grid ? gridGroups(window.grid.root) : []),
  ]);
  return [...gridGroups(grid.root), ...detached];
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
}

/**
 * The tabs of one window's layout of the worktree, in layout order: a preferred window's, else the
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
}: WorktreeTabsInput): WorktreeTabs {
  const parsed = layouts.flatMap(({ windowId, value }) => {
    const layout = parseLayout(value);
    return layout ? [{ windowId, layout }] : [];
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
    layoutGroups(layout).flatMap((group) =>
      group.views.flatMap((id): WorktreeTab[] => {
        const panel = layout.panels[id];
        if (!panel || panel.params?.incognito) return [];
        const { contentComponent: type, title = "", params } = panel;
        const visible = group.activeView === id;
        return [
          {
            id,
            type,
            title,
            active: visible && group.id === layout.activeGroup,
            visible,
            group: group.id,
            ...(params?.filePath === undefined ? {} : { filePath: params.filePath }),
            ...(type === "browser" ? { url: params?.url ?? "", unread: notified.has(id) } : {}),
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

  return {
    worktree,
    windowId: chosen?.windowId ?? null,
    tabs: [...(chosen ? tabsOf(chosen.layout) : []), ...waiting],
  };
}
