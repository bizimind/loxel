/**
 * Counts the runs of the external tools the server starts, such as git and ripgrep, for the
 * Resource Monitor. See docs/RESOURCE_MONITOR.md#tools-loxel-runs.
 *
 * It counts all the time, so it keeps a few numbers per tool and worktree, only for the last minute,
 * and writes nothing to disk. It never gets a tool's arguments.
 */
import { HISTORY_SAMPLE_MS } from "@/api/resource-history-model";
import type { ToolUsage } from "@/api/resource-usage-model";

import { cpuSecondsOf } from "./git-commands/git-exec";

/** Runs are counted per slot of this length. The oldest slot is dropped when a new one starts. */
const SLOT_MS = 5000;
const SLOTS = 12;

/**
 * Two samples further apart are not compared. The history takes one every `HISTORY_SAMPLE_MS`, and a
 * busy computer can be late. CPU times of ended runs are kept for the next sample for as long.
 */
export const MAX_SAMPLE_GAP_MS = 2.5 * HISTORY_SAMPLE_MS;

interface Tool {
  name: string;
  /** For git its subcommand, such as `status`. */
  command?: string;
  worktreePath: string | null;
}

interface Counts extends Tool {
  /** Runs started in each slot. The slot at `latest % SLOTS` is the newest. */
  runs: number[];
  latest: number;
}

export interface ToolRun extends Tool {
  pid: number;
  /** With that of the processes it waited for. Null while it runs, and if it is not known. */
  cpuSeconds: number | null;
}

interface TrackedRun extends ToolRun {
  ended: Promise<void>;
}

export interface ToolStart {
  name: string;
  command?: string;
  /** The directory it works in. Only the worktree around it is kept. */
  dir?: string;
  pid: number;
}

export class ToolRuns {
  private readonly countsByTool = new Map<string, Counts>();
  private readonly running = new Map<number, TrackedRun>();
  /** The runs that ended since the last sample. Empty while nothing samples. */
  private ended: ToolRun[] = [];
  private sampledAt = Number.NEGATIVE_INFINITY;
  private worktreeOf: (dir: string) => string | null = () => null;
  private pruned = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Set how to find the worktree a directory is in. Until then no run has one. */
  findWorktreesWith(worktreeOf: (dir: string) => string | null): void {
    this.worktreeOf = worktreeOf;
  }

  /**
   * Count a run. Call the returned function when its process has ended, with its CPU time, or null
   * if that is not known.
   */
  start({ name, command, dir, pid }: ToolStart): (cpuSeconds: number | null) => void {
    const worktreePath = dir === undefined ? null : this.worktreeOf(dir);
    const { promise, resolve } = Promise.withResolvers<void>();
    const run: TrackedRun = {
      ...{ name, command, worktreePath, pid },
      cpuSeconds: null,
      ended: promise,
    };
    const counts = this.countsOf(run);
    const slot = counts.latest % SLOTS;
    counts.runs[slot] = (counts.runs[slot] ?? 0) + 1;
    this.running.set(pid, run);
    return (cpuSeconds) => {
      // Another run can have its process number by now.
      if (this.running.get(pid) === run) this.running.delete(pid);
      run.cpuSeconds = cpuSeconds;
      // Keeps the tool in `counts` if it ran for longer than they cover.
      this.countsOf(run);
      if (this.now() - this.sampledAt <= MAX_SAMPLE_GAP_MS) this.ended.push(run);
      else this.ended = [];
      resolve();
    };
  }

  runningTools(): ToolRun[] {
    return [...this.running.values()];
  }

  /** The runs that ended since the last call. */
  takeEnded(): ToolRun[] {
    const { ended } = this;
    this.ended = [];
    this.sampledAt = this.now();
    return ended;
  }

  /** Waits for the end of `runs`, whose processes are gone, and takes them like `takeEnded`. */
  async takeOnceEnded(runs: readonly ToolRun[]): Promise<ToolRun[]> {
    const taken = new Set(runs);
    await Promise.all([...this.running.values()].filter((r) => taken.has(r)).map((r) => r.ended));
    this.ended = this.ended.filter((run) => !taken.has(run));
    return [...taken];
  }

  /** Whether a run has ended that is not in `known`. */
  hasEndedSince(known: readonly ToolRun[]): boolean {
    return this.ended.some((run) => !known.includes(run));
  }

  /** The runs of the last minute, for each tool and worktree. It can be none for one that ended. */
  counts(): Omit<ToolUsage, "cpuPercent">[] {
    this.prune(this.slotNow());
    const tools = new Map<string, Omit<ToolUsage, "cpuPercent">>();
    for (const { name, worktreePath, command, runs: slots } of this.countsByTool.values()) {
      const key = JSON.stringify([name, worktreePath]);
      const tool = tools.get(key) ?? { name, worktreePath, runs: 0, commands: [] };
      tools.set(key, tool);
      const runs = slots.reduce((sum, count) => sum + count, 0);
      tool.runs += runs;
      if (command !== undefined && runs > 0) tool.commands.push({ name: command, runs });
    }
    for (const { commands } of tools.values()) commands.sort((a, b) => b.runs - a.runs);
    return [...tools.values()];
  }

  private slotNow(): number {
    return Math.floor(this.now() / SLOT_MS);
  }

  private countsOf({ name, command, worktreePath }: Tool): Counts {
    const slot = this.slotNow();
    this.prune(slot);
    const key = JSON.stringify([name, command, worktreePath]);
    let counts = this.countsByTool.get(key);
    if (!counts) {
      const runs = Array.from({ length: SLOTS }, () => 0);
      counts = { name, command, worktreePath, runs, latest: slot };
      this.countsByTool.set(key, counts);
    }
    counts.latest = slot;
    return counts;
  }

  /** Once per slot, drop the runs that are too old, and the tools that did not run since. */
  private prune(slot: number): void {
    if (slot === this.pruned) return;
    const passed = Math.min(slot - this.pruned, SLOTS);
    this.pruned = slot;
    for (const [key, counts] of this.countsByTool) {
      if (slot - counts.latest >= SLOTS) {
        this.countsByTool.delete(key);
        continue;
      }
      for (let back = 0; back < passed; back++) counts.runs[(slot - back) % SLOTS] = 0;
    }
  }
}

export const toolRuns = new ToolRuns();

/** Count `proc` as a run of `tool`. Returns `proc`. */
export function trackTool<T extends Pick<Bun.Subprocess, "pid" | "exited" | "resourceUsage">>(
  tool: Omit<ToolStart, "pid">,
  proc: T,
): T {
  const end = toolRuns.start({ ...tool, pid: proc.pid });
  void proc.exited.then(() => end(cpuSecondsOf(proc)));
  return proc;
}
