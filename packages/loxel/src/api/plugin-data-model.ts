/**
 * What Electron main asks the server to read for a plugin (`POST /api/plugin-data`). Main has
 * checked the plugin's permissions, and names the worktree itself: a plugin never does.
 */
import { z } from "zod";

const WorktreeSchema = z.string();

export const PluginDataRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("worktrees") }),
  z.strictObject({ type: z.literal("git-status"), worktree: WorktreeSchema }),
  z.strictObject({
    type: z.literal("git-log"),
    worktree: WorktreeSchema,
    limit: z.int().min(1).max(200),
  }),
  z.strictObject({ type: z.literal("read-file"), worktree: WorktreeSchema, path: z.string() }),
  z.strictObject({ type: z.literal("list-files"), worktree: WorktreeSchema, path: z.string() }),
  z.strictObject({
    type: z.literal("run-command"),
    worktree: WorktreeSchema,
    /** As declared in the manifest, with its placeholder. */
    command: z.array(z.string()),
    number: z.number().optional(),
  }),
]);
export type PluginDataRequest = z.infer<typeof PluginDataRequestSchema>;
