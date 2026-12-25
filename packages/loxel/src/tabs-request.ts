/** `loxel tabs --json`: ask the server for the tabs open in a worktree. */
import { type WorktreeTabs, WorktreeTabsSchema } from "./api/tabs-model";
import { replyError } from "./open-request";

/**
 * The tabs open in `worktree` (any path in it), in the layout of the window `windowId` when it has
 * one there. `unix` is the server's socket. Throws when no server answers, or it refuses.
 */
export async function requestTabs(
  serverUrl: string,
  { worktree, windowId }: { worktree: string; windowId?: string },
  { unix }: { unix: string },
): Promise<WorktreeTabs> {
  const query = new URLSearchParams({ worktree, ...(windowId ? { windowId } : {}) });
  let res: Response;
  try {
    res = await fetch(`${serverUrl}/api/tabs?${query}`, { unix });
  } catch (err) {
    throw new Error(`Cannot reach Loxel at ${unix}`, { cause: err });
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(replyError(res, data));
  const reply = WorktreeTabsSchema.safeParse(data);
  if (!reply.success) throw new Error("Loxel sent an invalid list of tabs");
  return reply.data;
}
