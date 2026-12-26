/**
 * Counts the runs of the external tools the server starts, such as git and ripgrep, for the
 * Resource Monitor. See docs/RESOURCE_MONITOR.md#tools-loxel-runs.
 *
 * It counts all the time, so it keeps a few numbers per tool and worktree, only for the last minute,
 * and writes nothing to disk. It never gets a tool's arguments.
 */
import type { ToolUsage } from "@/api/resource-usage-model";

import { cpuSecondsOf } from "./git-commands/git-exec";

/** Runs are counted per slot of this length. The oldest slot is dropped when a new one starts. */
const SLOT_MS = 5000;
const SLOTS = 12;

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
  /** CPU time of the runs that ended since the last sample and that no sample has seen. */
  unseenCpuSeconds: number;
}

export interface RunningTool extends Tool {
  pid: number;
}

interface Run extends RunningTool {
  /** Whether a sample listed its process, and so has shown its CPU use. */
  isSeen: boolean;
  /** Set when it ended while a sample was being taken. */
  cpuSeconds?: number;
}

/** The runs of one tool in one worktree. The CPU time is what no sample has shown yet. */
export type ToolCounts = Omit<ToolUsage, "cpuPercent"> & { cpuSeconds: number };

export interface ToolStart {
  name: string;
  command?: string;
  /** The directory it works in. Only the worktree around it is kept. */
  dir?: string;
  pid: number;
}

export class ToolRuns {
  private readonly counts = new Map<string, Counts>();
  private readonly running = new Map<number, Run>();
  /** The runs that the sample being taken has asked for. */
  private sampling: readonly Run[] = [];
  private worktreeOf: (dir: string) => string | null = () => null;
  private pruned = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** Set how to find the worktree a directory is in. Until then no run has one. */
  findWorktreesWith(worktreeOf: (dir: string) => string | null): void {
    this.worktreeOf = worktreeOf;
  }

  /** Count a run. Call the returned function with its CPU time when it has ended. */
  start({ name, command, dir, pid }: ToolStart): (cpuSeconds: number) => void {
    const worktreePath = dir === undefined ? null : this.worktreeOf(dir);
    const run: Run = { name, command, worktreePath, pid, isSeen: false };
    const counts = this.countsOf(run);
    const slot = counts.latest % SLOTS;
    counts.runs[slot] = (counts.runs[slot] ?? 0) + 1;
    this.running.set(pid, run);
    return (cpuSeconds) => {
      // Another run can have its process number by now.
      if (this.running.get(pid) === run) this.running.delete(pid);
      // The sample can have its process or not, so `sample` decides.
      if (this.sampling.includes(run)) run.cpuSeconds = cpuSeconds;
      else this.addUnseen(run, cpuSeconds);
    };
  }

  /** The runs whose processes a sample can find. The sample ends with a call of `sample`. */
  runningTools(): readonly RunningTool[] {
    this.sampling = [...this.running.values()];
    return this.sampling;
  }

  /**
   * The runs of the last minute, and the CPU time since the last call. `sampled` has the processes
   * whose own CPU use is shown from now on.
   */
  sample(sampled: { has: (pid: number) => boolean }): ToolCounts[] {
    for (const run of new Set([...this.sampling, ...this.running.values()])) {
      if (sampled.has(run.pid)) run.isSeen = true;
      if (run.cpuSeconds !== undefined) this.addUnseen(run, run.cpuSeconds);
    }
    this.sampling = [];
    this.prune(this.slotNow());
    const tools = new Map<string, ToolCounts>();
    for (const counts of this.counts.values()) {
      const { name, worktreePath, command, unseenCpuSeconds } = counts;
      counts.unseenCpuSeconds = 0;
      const key = JSON.stringify([name, worktreePath]);
      const tool = tools.get(key) ?? { name, worktreePath, runs: 0, commands: [], cpuSeconds: 0 };
      tools.set(key, tool);
      const runs = counts.runs.reduce((sum, count) => sum + count, 0);
      tool.runs += runs;
      tool.cpuSeconds += unseenCpuSeconds;
      if (command !== undefined && runs > 0) tool.commands.push({ name: command, runs });
    }
    for (const { commands } of tools.values()) commands.sort((a, b) => b.runs - a.runs);
    return [...tools.values()];
  }

  private addUnseen(run: Run, cpuSeconds: number): void {
    if (!run.isSeen) this.countsOf(run).unseenCpuSeconds += cpuSeconds;
  }

  private slotNow(): number {
    return Math.floor(this.now() / SLOT_MS);
  }

  private countsOf({ name, command, worktreePath }: Tool): Counts {
    const slot = this.slotNow();
    this.prune(slot);
    const key = JSON.stringify([name, command, worktreePath]);
    let counts = this.counts.get(key);
    if (!counts) {
      const runs = Array.from({ length: SLOTS }, () => 0);
      counts = { name, command, worktreePath, runs, latest: slot, unseenCpuSeconds: 0 };
      this.counts.set(key, counts);
    }
    counts.latest = slot;
    return counts;
  }

  /** Once per slot, drop the runs that are too old, and the tools that did not run since. */
  private prune(slot: number): void {
    if (slot === this.pruned) return;
    const passed = Math.min(slot - this.pruned, SLOTS);
    this.pruned = slot;
    for (const [key, counts] of this.counts) {
      if (slot - counts.latest >= SLOTS) {
        this.counts.delete(key);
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
