/**
 * The answer of `GET /api/resource-usage`, for the Resource Monitor. The server reports each
 * process's own use and its owner. The window adds up the totals (`lib/resource-tree.ts`).
 */
import { z } from "zod";

/** What a process works for. Each process has one owner. */
export const ProcessOwnerSchema = z.discriminatedUnion("kind", [
  /** The terminal's shell, or something running below it. */
  z.object({ kind: z.literal("terminal"), terminalId: z.string() }),
  /** `worktreePath` is null for a server every worktree shares. */
  z.object({
    kind: z.literal("languageServer"),
    name: z.string(),
    worktreePath: z.string().nullable(),
  }),
  /** Another tool the server runs, such as git. `worktreePath` is null if it has no worktree. */
  z.object({ kind: z.literal("tool"), name: z.string(), worktreePath: z.string().nullable() }),
  z.object({ kind: z.literal("loxel"), part: z.enum(["app", "server", "terminalHost"]) }),
  /** Started in a terminal, but no longer below its shell. */
  z.object({
    kind: z.literal("detached"),
    terminalId: z.string().nullable(),
    worktreePath: z.string().nullable(),
  }),
]);
export type ProcessOwner = z.infer<typeof ProcessOwnerSchema>;

/** A process. The start time is needed because the system reuses process numbers. */
export const ProcessIdentitySchema = z.object({
  pid: z.number().int().positive(),
  started: z.number(),
});
export type ProcessIdentity = z.infer<typeof ProcessIdentitySchema>;

export const ProcessUsageSchema = ProcessIdentitySchema.extend({
  /** The parent process, or null if the parent has another owner. */
  parent: z.number().int().nullable(),
  name: z.string(),
  /** The command line. */
  command: z.string(),
  /** The known program (`TERMINAL_PROGRAMS`) it is, if it is one. */
  program: z.string().optional(),
  owner: ProcessOwnerSchema,
  /** Percent of one core since the last sample. Null for the first sample. */
  cpuPercent: z.number().nullable(),
  /**
   * The same for the commands it started that have ended since the last sample, without what was
   * already reported of them. Null if it is not known.
   */
  finishedCpuPercent: z.number().nullable(),
  /** Memory that belongs to this process alone, including compressed and swapped memory. */
  memoryBytes: z.number(),
  /**
   * Bytes per second read from and written to the disk since the last sample. Null for the first
   * sample, and for a process that cannot be read.
   */
  disk: z.object({ read: z.number(), written: z.number() }).nullable(),
});
export type ProcessUsage = z.infer<typeof ProcessUsageSchema>;

const TerminalUsageSchema = z.object({
  id: z.string(),
  /** Null for a Home terminal. */
  worktreePath: z.string().nullable(),
  /** The window that opened it. */
  windowId: z.string().nullable(),
  /** Whether a window has the terminal open. */
  isShown: z.boolean(),
  /** Time of the last input or output, in ms since the epoch. Null if unknown. */
  lastActiveAt: z.number().nullable(),
  /** Whether the user froze it: its shell and everything below are stopped until resumed. */
  isFrozen: z.boolean(),
});
export type TerminalUsage = z.infer<typeof TerminalUsageSchema>;

/** The runs of a tool the server starts, in one worktree. Most end before a sample can see them. */
const ToolUsageSchema = z.object({
  name: z.string(),
  /** Null if it works for no worktree. */
  worktreePath: z.string().nullable(),
  /** Runs started in the last minute. */
  runs: z.number().int(),
  /** The same for each git subcommand, most first. Empty for other tools. */
  commands: z.array(z.object({ name: z.string(), runs: z.number().int() })),
  /**
   * Percent of one core since the last sample, by the runs that are not in `processes`. Null for
   * the first sample.
   */
  cpuPercent: z.number().nullable(),
});
export type ToolUsage = z.infer<typeof ToolUsageSchema>;

/** Use of the whole computer. */
const MachineUsageSchema = z.object({
  /** Percent of all cores together. Null for the first sample. */
  cpuPercent: z.number().nullable(),
  cores: z.number().int(),
  memoryUsedBytes: z.number().nullable(),
  memoryTotalBytes: z.number(),
  swapUsedBytes: z.number().nullable(),
});
export type MachineUsage = z.infer<typeof MachineUsageSchema>;

export const ResourceUsageSchema = z.object({
  machine: MachineUsageSchema,
  processes: z.array(ProcessUsageSchema),
  terminals: z.array(TerminalUsageSchema),
  tools: z.array(ToolUsageSchema),
});
export type ResourceUsage = z.infer<typeof ResourceUsageSchema>;

/** The answer of `GET /api/resource-usage`. */
export const ResourceUsageAnswerSchema = ResourceUsageSchema.extend({
  /** The IDs of the open windows, to ask each for its tabs. */
  windows: z.array(z.string()),
});
export type ResourceUsageAnswer = z.infer<typeof ResourceUsageAnswerSchema>;

/** The body of `POST /api/resource-usage/end`. */
export const EndProcessesBodySchema = z.object({
  processes: z.array(ProcessIdentitySchema).min(1),
});

/** The body of `POST /api/resource-usage/restart-language-server`. */
export const RestartLanguageServerBodySchema = z.object({
  name: z.string(),
  worktreePath: z.string().nullable(),
});
