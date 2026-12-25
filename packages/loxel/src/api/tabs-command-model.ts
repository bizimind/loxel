/**
 * The changes `loxel tabs` and `loxel group` make to the tabs already open in a worktree: sent to
 * `POST /api/tabs`, and from there to one window (`tabs_command_request`). A `tab` is the `id`
 * `loxel tabs --json` prints, or `<group>/<id>`, which names the tab only while it is in that group.
 */
import { z } from "zod";

/** Where a tab goes: last (or `first`) in a group, or right beside another tab. */
export const TabTargetSchema = z.union([
  z.strictObject({ group: z.string().min(1), first: z.literal(true).optional() }),
  z.strictObject({ before: z.string().min(1) }),
  z.strictObject({ after: z.string().min(1) }),
]);
export type TabTarget = z.infer<typeof TabTargetSchema>;

export const TabsCommandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("move"), tab: z.string().min(1), target: TabTargetSchema }),
  z.strictObject({ action: z.literal("focus"), tab: z.string().min(1) }),
  /** Closes them once the user says so in the window. */
  z.strictObject({ action: z.literal("close"), tabs: z.array(z.string().min(1)).min(1) }),
  z.strictObject({
    action: z.literal("merge-groups"),
    group: z.string().min(1),
    into: z.string().min(1),
  }),
  /** `target` is a group, or a tab, which also comes to the front of its group. */
  z.strictObject({ action: z.literal("maximize"), target: z.string().min(1) }),
  z.strictObject({ action: z.literal("restore") }),
]);
export type TabsCommand = z.infer<typeof TabsCommandSchema>;

export const TabsCommandBodySchema = z.object({
  /** Any path in the worktree. */
  worktree: z.string().min(1),
  windowId: z.string().optional(),
  command: TabsCommandSchema,
});
export type TabsCommandBody = z.infer<typeof TabsCommandBodySchema>;

export const TabsCommandResultSchema = z.object({
  /** What the window could not do, one message each: none when it did all of it. */
  failures: z.array(z.string()),
  /** The window is asking the user, and has not done it yet. */
  asked: z.literal(true).optional(),
});
export type TabsCommandResult = z.infer<typeof TabsCommandResultSchema>;
