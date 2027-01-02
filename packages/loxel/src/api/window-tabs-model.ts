/** The tabs of a window in all worktrees at once, for the Resource Monitor. */
import { z } from "zod";

import { WindowTabSchema } from "./tabs-model";

const ListedTabSchema = WindowTabSchema.pick({
  id: true,
  title: true,
  type: true,
  filePath: true,
  terminalId: true,
  url: true,
}).extend({
  /** Null for a tab in Home. */
  worktreePath: z.string().nullable(),
  faviconUrl: z.string().optional(),
});
export type ListedTab = z.infer<typeof ListedTabSchema>;
export const ListedTabsSchema = z.array(ListedTabSchema);

/** The body of `POST /api/resource-usage/tabs`: whose tabs, and in which worktrees besides Home. */
export const ListWindowTabsBodySchema = z.object({
  windowId: z.string(),
  worktrees: z.array(z.string()),
});
