/**
 * Samples the processes Loxel runs, when a window or the history asks. See docs/RESOURCE_MONITOR.md.
 */
import { stat } from "node:fs/promises";

import type {
  ProcessIdentity,
  ProcessOwner,
  ProcessUsage,
  ResourceUsage,
  TerminalUsage,
  ToolUsage,
} from "@/api/resource-usage-model";
import { sameStart } from "@/lib/process-tree";

import { endProcessTrees } from "../kill-process-tree";
import { logger } from "../logger";
import { MAX_SAMPLE_GAP_MS, type ToolRun, toolRuns } from "../tool-runs";
import { type MonitorSample, programName } from "./history-sample";
import { type CpuTimes, readCpuTimes, readMachineUsage } from "./machine-usage";
import {
  type CounterSample,
  type ProcessCounters,
  type SampledProcess,
  countersBefore,
  perSecond,
  readCounters,
  unshownCpuSeconds,
  withEnded,
  withoutFinished,
} from "./process-counters";
import { type OwnedProcess, detachedProcesses, processesBelow } from "./process-owners";
import {
  type ListedProcess,
  type TerminalMarker,
  listAllProcesses,
  readProcessDetails,
  readTerminalMarkers,
} from "./process-reader";

const log = logger.child("server");

/** Requests within this time get the same sample. */
const MIN_SAMPLE_GAP_MS = 900;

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

interface Sample extends CounterSample {
  cpuTimes: CpuTimes;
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
    /** Gets each sample that has a sample before it to compare with. */
    private readonly onSample?: (sample: MonitorSample) => void,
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
    const all = await listAllProcesses();
    const listed = new Map(
      all.filter(({ zombie }) => !zombie).map((process) => [process.pid, process]),
    );
    // Read after the processes, since a tool can start while they are being listed.
    const roots = rootOwners(monitored, this.tools.runningTools());
    const owned = await this.findOwned(listed, roots, monitored);

    // Ended, but not collected by their parent yet.
    const ownedPids = new Set(owned.map(({ pid }) => pid));
    const zombies = all.filter(({ zombie, parent }) => zombie && ownedPids.has(parent));

    const details = await readProcessDetails(owned);
    const cpuTimes = readCpuTimes();
    const tracked = [...owned, ...zombies].map(({ pid }) => pid);
    const endedTools = this.tools.takeEnded();
    const runningTools = this.tools.runningTools();
    const { at, counters } = await readCounters([
      ...new Set([...tracked, ...runningTools.map(({ pid }) => pid)]),
    ]);
    // A tool that is gone has passed its time to the server, even if its end is not reported yet.
    endedTools.push(
      ...(await this.tools.takeOnceEnded(runningTools.filter(({ pid }) => !counters.has(pid)))),
    );
    // One that started and ended meanwhile may have passed it before or after the read.
    const isServerKnown = !this.tools.hasEndedSince(runningTools);
    // One that is no longer Loxel's still runs, and has passed nothing to its parent.
    const gone = new Set(tracked.filter((pid) => !counters.has(pid)));
    const there = new Map(
      all.filter(({ pid }) => !gone.has(pid)).map((process) => [process.pid, process]),
    );
    const isLinux = process.platform === "linux";
    const unshown = previous
      ? unshownCpuSeconds(endedTools, previous.processes, there, isLinux)
      : endedTools.map(() => null);
    const before = previous && {
      ...previous,
      processes: withoutTools(
        withEnded(previous.processes, there, isLinux),
        monitored.server,
        isServerKnown ? unshown : [null],
      ),
    };
    const tools = this.tools.counts().flatMap((tool): ToolUsage[] => {
      const seconds = endedTools.reduce(
        (sum, { name, worktreePath }, index) =>
          name === tool.name && worktreePath === tool.worktreePath
            ? sum + (unshown[index] ?? 0)
            : sum,
        0,
      );
      if (tool.runs === 0 && seconds === 0) return [];
      return [{ ...tool, cpuPercent: previous && (seconds / ((at - previous.at) / 1000)) * 100 }];
    });

    const sampled = new Map<number, SampledProcess>();
    const processes: ProcessUsage[] = [];
    const programs = new Map<number, string>();
    for (const zombie of zombies) {
      const { pid, started, parent } = zombie;
      const read = counters.get(pid);
      if (!read) continue;
      // Its parent gets all it used once it collects it. Until then it keeps the counters of the
      // last sample, so that what it used after that is not lost.
      sampled.set(pid, { ...(countersBefore(before, zombie) ?? read), started, parent });
    }
    for (const process of owned) {
      const { pid, started, parent, owner, ownerParent } = process;
      const read = counters.get(pid);
      if (!read) continue;
      const detail = details.get(pid);
      if (!detail) {
        sampled.set(pid, { ...read, started, parent });
        continue;
      }
      const now: ProcessCounters = {
        // `ps` prints zero for a process that has just ended.
        cpuSeconds:
          read.cpuSeconds ??
          Math.max(detail.psCpuSeconds ?? 0, countersBefore(before, process)?.cpuSeconds ?? 0),
        finishedCpuSeconds: process.discardsChildren ? null : read.finishedCpuSeconds,
        disk: read.disk,
      };
      sampled.set(pid, { ...now, started, parent });
      const fileName = detail.fileName ?? (process.isNameUnsafe ? null : process.name);
      programs.set(pid, programName(fileName, detail.name));
      const rate = (counterOf: (counters: ProcessCounters) => number | null | undefined) =>
        perSecond(before, process, counterOf(now), counterOf, at);
      const percent = (perCore: number | null) => perCore && perCore * 100;
      const [diskRead, diskWritten] = [rate((c) => c.disk?.read), rate((c) => c.disk?.written)];
      processes.push({
        pid,
        started,
        parent: ownerParent,
        name: detail.name,
        command: detail.command,
        program: detail.program,
        owner,
        cpuPercent: percent(rate((c) => c.cpuSeconds)),
        finishedCpuPercent: percent(rate((c) => c.finishedCpuSeconds)),
        memoryBytes: detail.memoryBytes,
        disk:
          diskRead === null || diskWritten === null
            ? null
            : { read: diskRead, written: diskWritten },
      });
    }

    const [machine, terminals] = await Promise.all([
      readMachineUsage(cpuTimes, previous?.cpuTimes ?? null),
      Promise.all(monitored.terminals.map((terminal) => terminalUsage(terminal, listed))),
    ]);
    this.last = {
      at,
      listed: new Set(all.map(({ pid }) => pid)),
      cpuTimes,
      processes: sampled,
      aboveLoxel: ancestorsOf(
        [monitored.app ?? monitored.server, monitored.server, ...monitored.terminalHosts],
        listed,
      ),
      usage: { machine, processes, terminals, tools },
    };
    if (previous) {
      const { usage } = this.last;
      this.onSample?.({ at: Date.now(), durationMs: at - previous.at, usage, programs });
    }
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
  tools: readonly ToolRun[],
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

/** Takes the time of ended tools off the server's finished commands, since they have rows. */
function withoutTools(
  before: ReadonlyMap<number, SampledProcess>,
  server: number,
  cpuSeconds: readonly (number | null)[],
): ReadonlyMap<number, SampledProcess> {
  const entry = before.get(server);
  if (!entry) return before;
  return new Map(before).set(server, cpuSeconds.reduce(withoutFinished, entry));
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
