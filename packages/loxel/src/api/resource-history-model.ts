/**
 * What `GET /api/resource-history` answers: how much Loxel and the computer used over time, and
 * which worktrees and terminals used the most in a stretch of it. See docs/RESOURCE_MONITOR.md.
 */
import { z } from "zod";

/** How often a sample is kept, also while the monitor is closed. */
export const HISTORY_SAMPLE_MS = 30_000;
/** Samples older than this are deleted. */
export const HISTORY_KEPT_MS = 24 * 60 * 60_000;
/** Use is added up in slots of this length, so a stretch of time starts and ends with one. */
export const HISTORY_SLOT_MS = 5 * 60_000;

/** Stands for the commands of a terminal that ended between two samples, whose names are not known. */
export const FINISHED_COMMANDS = "*";

/** What the history has a row for. It never holds a command line, a tab's title or an address. */
export const HistoryEntitySchema = z.object({
  /** `project`, `worktree`, `detached` and `loxel` without a name add up what is in them. */
  kind: z.enum(["project", "worktree", "terminal", "languageServer", "tool", "detached", "loxel"]),
  /** The folder of a project. Null for Home, and for what belongs to no worktree. */
  worktreePath: z.string().nullable(),
  /** A terminal's id, the name of a language server or tool, or a part of Loxel. */
  name: z.string().nullable(),
  /** One of the heaviest programs in it. Null for all of them together. */
  program: z.string().nullable(),
});
export type HistoryEntity = z.infer<typeof HistoryEntitySchema>;

const HistoryPointSchema = z.object({
  /** The end of the time it covers, in ms since the epoch. */
  at: z.number(),
  /** How long that time is. What no point covers was not recorded. */
  durationMs: z.number(),
  /** Percent of all cores together. */
  machineCpu: z.number().nullable(),
  /** Percent of one core. */
  loxelCpu: z.number(),
  machineMemory: z.number().nullable(),
  loxelMemory: z.number(),
});
export type HistoryPoint = z.infer<typeof HistoryPointSchema>;

export const HistoryTimelineSchema = z.object({
  cores: z.number().int(),
  memoryTotalBytes: z.number(),
  points: z.array(HistoryPointSchema),
});
export type HistoryTimeline = z.infer<typeof HistoryTimelineSchema>;

const HistoryUsageRowSchema = HistoryEntitySchema.extend({
  /** Percent of one core, on average over the recorded time. */
  cpu: z.number(),
  /** The most in one sample. */
  cpuPeak: z.number(),
  memory: z.number(),
  memoryPeak: z.number(),
  /** When it was last seen, in ms since the epoch. Null if it was there in the last sample. */
  endedAt: z.number().nullable(),
});
export type HistoryUsageRow = z.infer<typeof HistoryUsageRowSchema>;

export const HistoryUsageSchema = z.object({ rows: z.array(HistoryUsageRowSchema) });
export type HistoryUsage = z.infer<typeof HistoryUsageSchema>;
