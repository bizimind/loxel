/**
 * The tabs open in a worktree, as `GET /api/tabs` answers them and `loxel tabs --json` prints them.
 * Agents script against this shape: add fields, but don't rename or remove them.
 */
import { z } from "zod";

export const WorktreeTabSchema = z.object({
  /**
   * Names the tab in its worktree's layout: the tab's dockview panel id, the same after a worktree
   * switch or a reload. Opaque to callers. Never a browser page's `lxp_` id, which is also the
   * credential for controlling the page.
   */
  id: z.string(),
  /** The kind of panel: `terminal`, `browser`, `codeEditor`, `editor` (Markdown), ... */
  type: z.string(),
  title: z.string(),
  /** The layout's active tab: at most one is. */
  active: z.boolean(),
  /** The tab in front in its group. The user sees it if its group is on screen. */
  visible: z.boolean(),
  /**
   * The group (split) the tab is in now, as `layout` names it, shared by the tabs of one group; null for a running
   * terminal with no saved tab: normally one `loxel terminal` started in a worktree no window has
   * shown since, which gets its tab then.
   */
  group: z.string().nullable(),
  /** The file a tab shows. */
  filePath: z.string().optional(),
  /** The page a browser tab shows. */
  url: z.string().optional(),
  /** Whether a terminal's shell runs. */
  running: z.boolean().optional(),
  /** Whether a terminal or browser tab has notifications the user has not seen. */
  unread: z.boolean().optional(),
});
export type WorktreeTab = z.infer<typeof WorktreeTabSchema>;

export const WorktreeTabsSchema = z.object({
  /** The worktree's root. */
  worktree: z.string(),
  /** The window whose layout this is; null for one saved by a closed window, or for no layout. */
  windowId: z.string().nullable(),
  /** Whether that window shows the worktree now, rather than another one. */
  shown: z.boolean(),
  /** The group filling the editor area while it is maximized, which hides the others. */
  maximized: z.string().nullable(),
  /**
   * How the groups are arranged: one string per row of the editor area, naming the group in each
   * column. A group that spans rows or columns is named in each (`["g1 g2", "g1 g3"]`). One that
   * holds no listed tab, being empty or only incognito, is named too.
   */
  layout: z.array(z.string()),
  /** The width of each column of `layout`, as a percentage. */
  columns: z.array(z.string()),
  /** The height of each row of `layout`, as a percentage. */
  rows: z.array(z.string()),
  /** The groups that float over the others, in no row or column; left out when there are none. */
  floating: z.array(z.string()).optional(),
  tabs: z.array(WorktreeTabSchema),
});
export type WorktreeTabs = z.infer<typeof WorktreeTabsSchema>;
