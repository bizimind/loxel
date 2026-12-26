/**
 * What processes used since they started, and what passes from one that ends to its parent. See
 * docs/RESOURCE_MONITOR.md.
 */
import { readFile } from "node:fs/promises";

import type { ProcessIdentity } from "@/api/resource-usage-model";
import { sameStart } from "@/lib/process-tree";

import { readMacUsage } from "./macos-rusage";

/** The unit of CPU times in `/proc` (`USER_HZ`). It is 100 on x64 and arm64. */
const LINUX_TICKS_PER_SECOND = 100;

/** Data a process moved from and to the disk since it started. Reads from the cache do not count. */
interface DiskBytes {
  read: number;
  written: number;
}

/** Each is null if it cannot be read, such as for another user's process on macOS. */
export interface ProcessCounters {
  /** CPU time of the process itself. */
  cpuSeconds: number | null;
  /** CPU time of the children that ended and that it collected, and of theirs. */
  finishedCpuSeconds: number | null;
  disk: DiskBytes | null;
}

const NOTHING_USED: ProcessCounters = {
  cpuSeconds: 0,
  finishedCpuSeconds: 0,
  disk: { read: 0, written: 0 },
};

const UNKNOWN_COUNTERS: ProcessCounters = {
  cpuSeconds: null,
  finishedCpuSeconds: null,
  disk: null,
};

export interface SampledProcess extends ProcessCounters {
  started: number;
  /** Its real parent, whoever owns it. */
  parent: number;
}

/** The part of a sample that the next one is compared with. */
export interface CounterSample {
  /** When the counters were read, on `performance.now()`'s clock. */
  at: number;
  /** The numbers of all processes of the system. */
  listed: ReadonlySet<number>;
  processes: ReadonlyMap<number, SampledProcess>;
}

// -- Reading --

function readMacCounters(pid: number): ProcessCounters {
  const usage = readMacUsage(pid);
  if (!usage) return UNKNOWN_COUNTERS;
  const { cpuSeconds, finishedCpuSeconds, diskReadBytes, diskWrittenBytes } = usage;
  return {
    cpuSeconds,
    finishedCpuSeconds,
    disk: { read: diskReadBytes, written: diskWrittenBytes },
  };
}

async function readLinuxCounters(pid: number): Promise<ProcessCounters> {
  // Some processes of the same user do not allow reading `io`.
  const [stat, io] = await Promise.all(
    ["stat", "io"].map((file) => readFile(`/proc/${pid}/${file}`, "utf8").catch(() => "")),
  );
  return { ...parseLinuxCpu(stat ?? ""), disk: parseLinuxDisk(io ?? "") };
}

/** Parses `/proc/<pid>/stat`. The name in the second field can contain spaces and brackets. */
export function parseLinuxCpu(stat: string): Omit<ProcessCounters, "disk"> {
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const [user, system, childUser, childSystem] = fields.slice(11, 15).map(Number);
  if (
    user === undefined ||
    system === undefined ||
    childUser === undefined ||
    childSystem === undefined
  ) {
    return UNKNOWN_COUNTERS;
  }
  return {
    cpuSeconds: (user + system) / LINUX_TICKS_PER_SECOND,
    finishedCpuSeconds: (childUser + childSystem) / LINUX_TICKS_PER_SECOND,
  };
}

/** Parses `/proc/<pid>/io`. Its `rchar` and `wchar` also count pipes and the cache. */
export function parseLinuxDisk(io: string): DiskBytes | null {
  const [, read] = /^read_bytes: (\d+)$/m.exec(io) ?? [];
  const [, written] = /^write_bytes: (\d+)$/m.exec(io) ?? [];
  if (read === undefined || written === undefined) return null;
  return { read: Number(read), written: Number(written) };
}

/** Whether the system still has the process, running or ended and not collected yet. */
function exists(pid: number): boolean {
  try {
    // Signal 0 is never sent. It only checks the number.
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // Another user's process is there, but may not be signalled.
    return err instanceof Error && "code" in err && err.code === "EPERM";
  }
}

/** Reads the counters of `pids`, leaving out processes that are gone. */
export function readCounters(
  pids: readonly number[],
): Promise<{ at: number; counters: Map<number, ProcessCounters> }> {
  const read = process.platform === "darwin" ? readMacCounters : readLinuxCounters;
  return readTogether(pids, read, exists);
}

/**
 * Reads until no process went away during a read. When one does, its parent may have been read
 * before or after getting its time, and the time would count twice or not at all. Each new round has
 * fewer processes, so this ends.
 */
export async function readTogether(
  pids: readonly number[],
  read: (pid: number) => ProcessCounters | Promise<ProcessCounters>,
  isThere: (pid: number) => boolean,
): Promise<{ at: number; counters: Map<number, ProcessCounters> }> {
  let remaining = pids;
  for (;;) {
    const at = performance.now();
    const entries = await Promise.all(
      remaining.map(async (pid) => [pid, await read(pid)] as const),
    );
    const still = remaining.filter(isThere);
    if (still.length === remaining.length) return { at, counters: new Map(entries) };
    remaining = still;
  }
}

// -- Comparing --

/** The counters of a process at the last sample. Undefined if they are not known. */
export function countersBefore(
  previous: CounterSample | null,
  { pid, started }: ProcessIdentity,
): ProcessCounters | undefined {
  if (!previous) return undefined;
  const before = previous.processes.get(pid);
  if (before && sameStart(before.started, started)) return before;
  // Everything a new process used falls between the samples.
  const isNew = before !== undefined || !previous.listed.has(pid);
  return isNew ? NOTHING_USED : undefined;
}

/**
 * How much a counter of a process grew per second between `previous` and `at`. `now` is the counter
 * at `at`, and `counterOf` reads it from the last sample. Null if there is nothing to compare with.
 */
export function perSecond(
  previous: CounterSample | null,
  process: ProcessIdentity,
  now: number | null | undefined,
  counterOf: (counters: ProcessCounters) => number | null | undefined,
  at: number,
): number | null {
  const before = countersBefore(previous, process);
  const counter = before && counterOf(before);
  if (!previous || typeof now !== "number" || typeof counter !== "number") return null;
  return Math.max(0, now - counter) / ((at - previous.at) / 1000);
}

/**
 * The system adds the CPU time of an ended process to the parent that collects it, and Linux its
 * disk use too. What the last sample already counted would then count again. Returns `before` with
 * the counters of the processes that are gone since added to the closest process above them that is
 * in `now`. If one of them is not known, neither is that of the process above.
 *
 * On Linux, a process whose parent has ended can move to one further up (a "subreaper", as in a
 * container). If both ended, it is not known who collected it, so all processes above get it: that
 * shows too little for one sample, rather than its time twice.
 */
export function withEnded(
  before: ReadonlyMap<number, SampledProcess>,
  now: ReadonlyMap<number, Pick<SampledProcess, "started">>,
  isLinux: boolean,
): ReadonlyMap<number, SampledProcess> {
  const isThere = (pid: number, { started }: SampledProcess) => {
    const process = now.get(pid);
    return process !== undefined && sameStart(process.started, started);
  };
  const corrected = new Map(before);
  for (const [pid, ended] of before) {
    if (isThere(pid, ended)) continue;
    const cpuSeconds = addKnown(ended.cpuSeconds, ended.finishedCpuSeconds);
    let hasParent = true;
    // Protects against a loop, which reused numbers could make.
    const passed = new Set([pid]);
    for (let above = ended.parent; !passed.has(above);) {
      passed.add(above);
      const heir = corrected.get(above);
      if (!heir) break;
      if (isThere(above, heir)) {
        corrected.set(above, {
          ...withoutFinished(heir, cpuSeconds),
          disk: isLinux ? addDisk(heir.disk, ended.disk) : heir.disk,
        });
        if (hasParent || !isLinux) break;
      } else {
        hasParent = false;
      }
      above = heir.parent;
    }
  }
  return corrected;
}

/**
 * `before` changed so that `cpuSeconds` of its children that ended since do not count as its finished
 * commands, because they are reported elsewhere. Null if their time is not known.
 */
export function withoutFinished(before: SampledProcess, cpuSeconds: number | null): SampledProcess {
  return { ...before, finishedCpuSeconds: addKnown(before.finishedCpuSeconds, cpuSeconds) };
}

/**
 * How much of the CPU time of each run in `ended` the last sample did not have. `withEnded` takes
 * off what it had of a run and of the processes below it that are gone too, so this is the rest.
 * Null if it is not known.
 */
export function unshownCpuSeconds(
  ended: readonly { pid: number; cpuSeconds: number | null }[],
  before: ReadonlyMap<number, SampledProcess>,
  now: ReadonlyMap<number, Pick<SampledProcess, "started">>,
  isLinux: boolean,
): (number | null)[] {
  // As if the runs were still there, so that each gets the time of what ended below it.
  const sampledRuns = ended.flatMap(({ pid }) => {
    const run = before.get(pid);
    return run ? [[pid, run] as const] : [];
  });
  const kept = withEnded(before, new Map([...now, ...sampledRuns]), isLinux);
  return ended.map(({ pid, cpuSeconds }) => {
    const run = kept.get(pid);
    if (!run) return cpuSeconds;
    const shown = addKnown(run.cpuSeconds, run.finishedCpuSeconds);
    return cpuSeconds === null || shown === null ? null : Math.max(0, cpuSeconds - shown);
  });
}

const addKnown = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);

const addDisk = (a: DiskBytes | null, b: DiskBytes | null): DiskBytes | null =>
  a && b && { read: a.read + b.read, written: a.written + b.written };
