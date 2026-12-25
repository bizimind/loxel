/** `loxel tabs` and `loxel group`: ask the server for a worktree's tabs, or to change them. */
import type { z } from "zod";

import {
  type TabsCommandBody,
  type TabsCommandResult,
  TabsCommandResultSchema,
} from "./api/tabs-command-model";
import { type WorktreeTabs, WorktreeTabsSchema } from "./api/tabs-model";
import { replyError } from "./open-request";

/**
 * Send a request to the server at the socket `unix`, and parse its reply. Throws when no server
 * answers, or it refuses.
 */
async function request<T>(
  url: string,
  init: RequestInit & { unix: string },
  schema: z.ZodType<T>,
  invalid: string,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    throw new Error(`Cannot reach Loxel at ${init.unix}`, { cause: err });
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(replyError(res, data));
  const reply = schema.safeParse(data);
  if (!reply.success) throw new Error(invalid);
  return reply.data;
}

/**
 * The tabs open in `worktree` (any path in it), in the layout of the window `windowId` when it has
 * one there.
 */
export function requestTabs(
  serverUrl: string,
  { worktree, windowId }: { worktree: string; windowId?: string },
  { unix }: { unix: string },
): Promise<WorktreeTabs> {
  const query = new URLSearchParams({ worktree, ...(windowId ? { windowId } : {}) });
  return request(
    `${serverUrl}/api/tabs?${query}`,
    { unix },
    WorktreeTabsSchema,
    "Loxel sent an invalid list of tabs",
  );
}

/** Change the tabs {@link requestTabs} lists. Resolves to what the window could not do. */
export function requestTabsCommand(
  serverUrl: string,
  body: TabsCommandBody,
  { unix }: { unix: string },
): Promise<TabsCommandResult> {
  return request(
    `${serverUrl}/api/tabs`,
    {
      unix,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
    TabsCommandResultSchema,
    "Loxel sent an invalid reply",
  );
}
