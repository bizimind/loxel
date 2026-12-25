/**
 * The tabs open in a worktree, as `GET /api/tabs` answers them and `loxel tabs --json` prints them.
 * Agents script against this shape: add fields, but don't rename or remove them.
 */
import { z } from "zod";

/** A group, or parts of the editor area sitting side by side or stacked, in that order. */
export type LayoutNode =
  | { group: string }
  | { arrange: "left-to-right" | "top-to-bottom"; children: LayoutNode[] };
const LayoutNodeSchema: z.ZodType<LayoutNode> = z.union([
  z.object({ group: z.string() }),
  z.object({
    arrange: z.enum(["left-to-right", "top-to-bottom"]),
    /** At least two, none arranged the same way as this. */
    children: z.array(z.lazy(() => LayoutNodeSchema)),
  }),
]);

export const WorktreeTabSchema = z.object({
  /**
   * Names the tab in its worktree's layout: the tab's dockview panel id, the same after a worktree
   * switch or a reload. Opaque to callers. Never a browser page's `lxp_` id, which is also the
   * credential for controlling the page.
   */
  id: z.string(),
  /** The kind of panel: `terminal`, `browser`, `code-editor`, `diff`, ... */
  type: z.string(),
  /**
   * What a panel that shows several kinds of content shows: a `diff`'s `git`, `patch` or `files`, a
   * `code-editor`'s `file` or `virtual` (text with no file, from a language server).
   */
  source: z.string().optional(),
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
  /** How the groups are arranged in the editor area; null when it has none. */
  layout: LayoutNodeSchema.nullable(),
  /** The groups that float over the others, not in `layout`; left out when there are none. */
  floating: z.array(z.string()).optional(),
  tabs: z.array(WorktreeTabSchema),
});
export type WorktreeTabs = z.infer<typeof WorktreeTabsSchema>;
