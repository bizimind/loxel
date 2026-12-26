/**
 * Samples the processes Loxel runs, when a window asks. See docs/RESOURCE_MONITOR.md.
 */
import { access, stat } from "node:fs/promises";

import type {
  ProcessIdentity,
  ProcessOwner,
  ProcessUsage,
  ResourceUsage,
  TerminalUsage,
} from "@/api/resource-usage-model";
import { sameStart } from "@/lib/process-tree";

import { endProcessTrees } from "../kill-process-tree";
import { logger } from "../logger";
import { type RunningTool, toolRuns } from "../tool-runs";
import { type CpuTimes, readCpuTimes, readMachineUsage } from "./machine-usage";
import { type OwnedProcess, detachedProcesses, processesBelow } from "./process-owners";
import {
  type DiskBytes,
  type ListedProcess,
  type ProcessDetails,
  type TerminalMarker,
  listAllProcesses,
  readProcessDetails,
  readTerminalMarkers,
} from "./process-reader";

const log = logger.child("server");

/** Requests within this time get the same sample. */
const MIN_SAMPLE_GAP_MS = 900;
/** Rates are not computed from a sample older than this. */
const MAX_SAMPLE_GAP_MS = 15_000;

export interface MonitoredTerminal {
  id: string;
  /** Its shell, or null while it is starting. */
  pid: number | null;
  worktreePath: string | null;
  windowId: string | null;
  /** Whether a window has it open. */
  isShown: boolean;
}

export interface MonitoredLanguageServer {
  name: string;
  worktreePath: string | null;
  pid: number;
}

/** The processes whose numbers Loxel knows. All others are found from these. */
export interface MonitoredProcesses {
  app: number | null;
  server: number;
  terminalHosts: readonly number[];
  terminals: readonly MonitoredTerminal[];
  languageServers: readonly MonitoredLanguageServer[];
}

/** What is kept of a process, to compute rates from the next sample. */
interface SampledProcess
  extends Pick<ListedProcess, "started" | "parent">, Pick<ProcessDetails, "cpuSeconds" | "disk"> {}

interface Sample {
  /** When its processes were read, on `performance.now()`'s clock. */
  at: number;
  /** The numbers of all processes of the system. */
  listed: ReadonlySet<number>;
  cpuTimes: CpuTimes;
  processes: ReadonlyMap<number, SampledProcess>;
  /** The processes above Loxel's own. Ending one would end Loxel. */
  aboveLoxel: ReadonlySet<number>;
  usage: ResourceUsage;
}

/** A value kept for a process. `started` detects that another process has its number now. */
interface Remembered<T> {
  started: number;
  value: T;
}

export class ResourceMonitor {
  private last: Sample | null = null;
  private sampling: Promise<Sample> | null = null;
  /**
   * The terminal each process was last seen in. It is still known after the process leaves the
   * terminal.
   */
  private readonly seenIn = new Map<number, Remembered<TerminalMarker>>();
  /** The marker from the environment of every other process. Each is read once. */
  private readonly environments = new Map<number, Remembered<TerminalMarker | null>>();

  constructor(
    private readonly monitored: () => MonitoredProcesses,
    /** The CLI socket of this Loxel. It identifies this Loxel's terminals. */
    private readonly socketPath: string,
    private readonly minSampleGapMs = MIN_SAMPLE_GAP_MS,
    private readonly tools = toolRuns,
  ) {}

  async usage(): Promise<ResourceUsage> {
    if (this.last && performance.now() - this.last.at < this.minSampleGapMs) return this.last.usage;
    this.sampling ??= this.sample().finally(() => {
      this.sampling = null;
    });
    return (await this.sampling).usage;
  }

  /**
   * End `processes` and everything below them. Returns how many of them are being ended.
   * Loxel's own processes are skipped, and so are processes above them.
   */
  end(processes: readonly ProcessIdentity[]): number {
    const listed = this.last?.usage.processes ?? [];
    const ending = processes.filter(
      ({ pid, started }) =>
        !this.last?.aboveLoxel.has(pid) &&
        listed.some(
          (process) =>
            process.pid === pid &&
            sameStart(process.started, started) &&
            (process.owner.kind === "terminal" || process.owner.kind === "detached"),
        ),
    );
    if (ending.length > 0) {
      endProcessTrees(ending).catch((err: unknown) => {
        log.warn("Could not end processes", { error: err });
      });
    }
    return ending.length;
  }

  private async sample(): Promise<Sample> {
    const previous = this.recentSample();
    const monitored = this.monitored();
    const listed = new Map((await listAllProcesses()).map((process) => [process.pid, process]));
    // Read after the processes, since a tool can start while they are being listed.
    const running = this.tools.runningTools();
    const owned = await this.findOwned(listed, rootOwners(monitored, running), monitored);

    const cpuTimes = readCpuTimes();
    const at = performance.now();
    const details = await readProcessDetails(owned);
    const tools = this.tools
      .sample(details)
      .map(({ cpuSeconds, ...tool }) => ({
        ...tool,
        cpuPercent: previous && (cpuSeconds / ((at - previous.at) / 1000)) * 100,
      }));
    let sampled: ReadonlyMap<number, SampledProcess> = new Map(
      owned.flatMap(({ pid, started, parent }) => {
        const detail = details.get(pid);
        if (!detail) return [];
        return [[pid, { started, parent, cpuSeconds: detail.cpuSeconds, disk: detail.disk }]];
      }),
    );
    let before = previous;
    if (previous && process.platform === "linux") {
      const waiting = await unreaped(previous.processes, sampled, listed);
      const baseline = withEndedDisk(previous.processes, new Map([...sampled, ...waiting]));
      before = { ...previous, processes: baseline };
      sampled = withWaiting(sampled, waiting.keys(), baseline);
    }
    const processes = owned.flatMap((process): ProcessUsage[] => {
      const detail = details.get(process.pid);
      if (!detail) return [];
      const { pid, started, name, owner } = process;
      const identity = { pid, started };
      const cpu = perSecond(before, identity, detail.cpuSeconds, (p) => p.cpuSeconds, at);
      const read = perSecond(before, identity, detail.disk?.read, (p) => p.disk?.read, at);
      const written = perSecond(before, identity, detail.disk?.written, (p) => p.disk?.written, at);
      return [
        {
          pid,
          started,
          parent: process.ownerParent,
          name,
          command: detail.command,
          owner,
          cpuPercent: cpu === null ? null : cpu * 100,
          memoryBytes: detail.memoryBytes,
          disk: read === null || written === null ? null : { read, written },
        },
      ];
    });

    const [machine, terminals] = await Promise.all([
      readMachineUsage(cpuTimes, previous?.cpuTimes ?? null),
      Promise.all(monitored.terminals.map((terminal) => terminalUsage(terminal, listed))),
    ]);
    this.last = {
      at,
      listed: new Set(listed.keys()),
      cpuTimes,
      processes: sampled,
      aboveLoxel: ancestorsOf(
        [monitored.app ?? monitored.server, monitored.server, ...monitored.terminalHosts],
        listed,
      ),
      usage: { machine, processes, terminals, tools },
    };
    return this.last;
  }

  private recentSample(): Sample | null {
    const { last } = this;
    return last && performance.now() - last.at <= MAX_SAMPLE_GAP_MS ? last : null;
  }

  private async findOwned(
    listed: ReadonlyMap<number, ListedProcess>,
    roots: ReadonlyMap<number, ProcessOwner>,
    monitored: MonitoredProcesses,
  ): Promise<OwnedProcess[]> {
    const below = processesBelow(listed, roots);
    forgetGone(this.seenIn, listed);
    forgetGone(this.environments, listed);

    const worktrees = new Map(
      monitored.terminals.map(({ id, worktreePath }) => [id, worktreePath]),
    );
    for (const { pid, started, owner } of below.values()) {
      if (owner.kind !== "terminal") continue;
      const { terminalId } = owner;
      const worktreePath = worktrees.get(terminalId) ?? null;
      this.seenIn.set(pid, { started, value: { terminalId, worktreePath } });
    }

    const unowned = new Map([...listed].filter(([pid]) => !below.has(pid)));
    const unread = [...unowned.keys()].filter((pid) => !this.environments.has(pid));
    const read = await readTerminalMarkers(unread, this.socketPath);
    for (const pid of unread) {
      const process = unowned.get(pid);
      if (!process) continue;
      this.environments.set(pid, { started: process.started, value: read.get(pid) ?? null });
    }
    const markers = new Map(
      [...unowned.keys()].flatMap((pid) => {
        const marker = this.seenIn.get(pid)?.value ?? this.environments.get(pid)?.value;
        return marker ? [[pid, marker] as const] : [];
      }),
    );
    return [...below.values(), ...detachedProcesses(unowned, markers)];
  }
}

function rootOwners(
  monitored: MonitoredProcesses,
  tools: readonly RunningTool[],
): Map<number, ProcessOwner> {
  const { app, server, terminalHosts, terminals, languageServers } = monitored;
  const roots = new Map<number, ProcessOwner>();
  if (app !== null) roots.set(app, { kind: "loxel", part: "app" });
  roots.set(server, { kind: "loxel", part: "server" });
  for (const pid of terminalHosts) roots.set(pid, { kind: "loxel", part: "terminalHost" });
  for (const { id, pid } of terminals) {
    if (pid !== null) roots.set(pid, { kind: "terminal", terminalId: id });
  }
  for (const { pid, name, worktreePath } of tools) {
    roots.set(pid, { kind: "tool", name, worktreePath });
  }
  for (const { pid, name, worktreePath } of languageServers) {
    roots.set(pid, { kind: "languageServer", name, worktreePath });
  }
  return roots;
}

function ancestorsOf(
  pids: readonly number[],
  listed: ReadonlyMap<number, ListedProcess>,
): Set<number> {
  const above = new Set<number>();
  for (const pid of pids) {
    for (let at = listed.get(pid)?.parent; at !== undefined && !above.has(at);) {
      above.add(at);
      at = listed.get(at)?.parent;
    }
  }
  return above;
}

/** Drop the entries of processes that have ended. */
function forgetGone<T>(
  remembered: Map<number, Remembered<T>>,
  listed: ReadonlyMap<number, ListedProcess>,
): void {
  for (const [pid, { started }] of remembered) {
    const process = listed.get(pid);
    if (!process || !sameStart(process.started, started)) remembered.delete(pid);
  }
}

/**
 * How much a counter of a process grew per second between `previous` and `at`. `now` is the counter
 * at `at`, and `counterOf` reads it from the last sample. Null if there is nothing to compare with.
 */
export function perSecond(
  previous: Pick<Sample, "at" | "listed" | "processes"> | null,
  { pid, started }: ProcessIdentity,
  now: number | undefined,
  counterOf: (process: SampledProcess) => number | undefined,
  at: number,
): number | null {
  if (!previous || now === undefined) return null;
  const elapsedSeconds = (at - previous.at) / 1000;
  const before = previous.processes.get(pid);
  if (before && sameStart(before.started, started)) {
    const counter = counterOf(before);
    return counter === undefined ? null : Math.max(0, now - counter) / elapsedSeconds;
  }
  // Everything a new process used falls between the samples.
  const isNew = before !== undefined || !previous.listed.has(pid);
  return isNew ? now / elapsedSeconds : null;
}

/**
 * The processes of `before` that are missing in `sampled` but that Linux still has. Most have ended
 * and their parent has not collected them yet. Only then does Linux add their disk use to it.
 */
async function unreaped(
  before: ReadonlyMap<number, SampledProcess>,
  sampled: ReadonlyMap<number, SampledProcess>,
  listed: ReadonlyMap<number, ListedProcess>,
): Promise<Map<number, SampledProcess>> {
  const missing = [...before].filter(([pid, { started }]) => {
    const process = listed.get(pid);
    return !sampled.has(pid) && (!process || sameStart(process.started, started));
  });
  const kept = await Promise.all(
    missing.map(async (entry) => {
      const exists = await access(`/proc/${entry[0]}`).then(
        () => true,
        () => false,
      );
      return exists ? [entry] : [];
    }),
  );
  return new Map(kept.flat());
}

/**
 * Keeps the processes in `waiting` for the next sample. Their counters come from `baseline`, which
 * has the disk use of their own ended children. They pass it on when they are collected.
 */
export function withWaiting(
  sampled: ReadonlyMap<number, SampledProcess>,
  waiting: Iterable<number>,
  baseline: ReadonlyMap<number, SampledProcess>,
): ReadonlyMap<number, SampledProcess> {
  const kept = [...waiting].flatMap((pid) => {
    const process = baseline.get(pid);
    return process ? [[pid, process] as const] : [];
  });
  return new Map([...sampled, ...kept]);
}

/**
 * Linux adds the disk use of an ended process to its parent. Without a correction, the parent would
 * seem to do all of it at once. Returns `before` with the counters of the processes that ended since
 * added to the closest process above them that still runs. If the use of an ended process is not
 * known, neither is that of the process above it.
 */
export function withEndedDisk(
  before: ReadonlyMap<number, SampledProcess>,
  now: ReadonlyMap<number, Pick<SampledProcess, "started">>,
): ReadonlyMap<number, SampledProcess> {
  const isRunning = (pid: number, { started }: SampledProcess) => {
    const process = now.get(pid);
    return process !== undefined && sameStart(process.started, started);
  };
  const corrected = new Map(before);
  for (const [pid, ended] of before) {
    if (isRunning(pid, ended)) continue;
    const passed = new Set([pid]);
    let above = ended.parent;
    for (let at = before.get(above); at && !isRunning(above, at); at = before.get(above)) {
      if (passed.has(above)) break;
      passed.add(above);
      above = at.parent;
    }
    const heir = corrected.get(above);
    if (heir?.disk && !passed.has(above)) {
      corrected.set(above, { ...heir, disk: ended.disk && addDisk(heir.disk, ended.disk) });
    }
  }
  return corrected;
}

const addDisk = (a: DiskBytes, b: DiskBytes): DiskBytes => ({
  read: a.read + b.read,
  written: a.written + b.written,
});

/** Input and output update the times of the terminal's device file. */
async function terminalUsage(
  { id, pid, worktreePath, windowId, isShown }: MonitoredTerminal,
  listed: ReadonlyMap<number, ListedProcess>,
): Promise<TerminalUsage> {
  const shell = pid === null ? undefined : listed.get(pid);
  const tty = shell?.tty;
  const device = tty ? await stat(`/dev/${tty}`).catch(() => null) : null;
  const lastActiveAt = device ? Math.max(device.mtimeMs, device.atimeMs) : null;
  const isFrozen = shell?.stopped ?? false;
  return { id, worktreePath, windowId, isShown, lastActiveAt, isFrozen };
}
