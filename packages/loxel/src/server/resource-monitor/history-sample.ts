/**
 * Turns the monitor's samples into what the history keeps: numbers for each worktree, terminal,
 * language server and tool, and the heaviest programs by name. See docs/RESOURCE_MONITOR.md#history.
 */
import {
  FINISHED_COMMANDS,
  type HistoryEntity,
  type HistoryPoint,
} from "@/api/resource-history-model";
import type { ProcessUsage, ResourceUsage } from "@/api/resource-usage-model";

/** Of each terminal, this many programs are kept by CPU and as many by memory. */
const MAX_PROGRAMS = 5;
/** Programs below both are not kept. */
const MIN_PROGRAM_CPU = 1;
const MIN_PROGRAM_MEMORY = 50 * 1024 ** 2;

/** A sample of the monitor, with the time it covers. */
export interface MonitorSample {
  /** In ms since the epoch. */
  at: number;
  /** The time since the sample before it. */
  durationMs: number;
  usage: ResourceUsage;
  /** The name to keep for each process. See {@link programName}. */
  programs: ReadonlyMap<number, string>;
}

/** The use of one entity over a {@link HistorySample}. */
export interface EntityUse {
  entity: HistoryEntity;
  /** Percent of one core. */
  cpu: number;
  memory: number;
}

export interface HistorySample {
  point: HistoryPoint;
  uses: EntityUse[];
  /** The keys of everything that ran, also of programs too light to be in `uses`. */
  seen: string[];
}

export const entityKey = ({ kind, worktreePath, name, program }: HistoryEntity): string =>
  JSON.stringify([kind, worktreePath, name, program]);

const PLAIN_NAME = /^[\w.+-]{1,40}$/;
const VERSION = /^\d[\d.]*$/;

/** Kept for a process that has no name that is safe to keep. */
const UNKNOWN_PROGRAM = "(unknown)";

/**
 * The name to keep for a process. `fileName` is the name of its program's file, from the system, or
 * null if that is not known.
 * `ownName` is what the process calls itself. It can hold arguments and even secrets, so it is only
 * used where the file's name is not known, was cut or is a version number (`claude`), and if it is one
 * plain word.
 */
export function programName(fileName: string | null, ownName: string): string {
  const isBetter = fileName === null || VERSION.test(fileName) || ownName.startsWith(fileName);
  return isBetter && PLAIN_NAME.test(ownName) ? ownName : (fileName ?? UNKNOWN_PROGRAM);
}

interface Total {
  entity: HistoryEntity;
  /** Percent and bytes, each times the ms they lasted. */
  cpu: number;
  memory: number;
}

/** Looks up the folders that the history has rows for. */
export interface HistoryPlaces {
  /** The folder of the project a worktree is in. */
  projectOf: (worktreePath: string) => string | null;
  /** Whether the worktree is still there. */
  exists: (worktreePath: string) => boolean;
}

/**
 * Adds up samples until one is taken for the history. While the monitor is open there are many
 * short ones, and their peaks would not compare with those of the time it is closed.
 */
export class HistoryAccumulator {
  private totals = new Map<string, Total>();
  private durationMs = 0;
  private at = 0;
  private readonly machine = { cpu: 0, memory: 0, isCpuKnown: true, isMemoryKnown: true };
  private readonly loxel = { cpu: 0, memory: 0 };

  constructor(private readonly places: HistoryPlaces) {}

  /** Add `sample`. Returns the keys of everything in it, also of programs too light to be kept. */
  add({ at, durationMs, usage: measured, programs }: MonitorSample): Set<string> {
    const usage = this.withoutRemoved(measured);
    this.at = at;
    this.durationMs += durationMs;
    const { machine } = this;
    machine.cpu += (usage.machine.cpuPercent ?? 0) * durationMs;
    machine.memory += (usage.machine.memoryUsedBytes ?? 0) * durationMs;
    machine.isCpuKnown &&= usage.machine.cpuPercent !== null;
    machine.isMemoryKnown &&= usage.machine.memoryUsedBytes !== null;

    const seen = new Set<string>();
    const addTo = (entity: HistoryEntity, cpu: number, memory: number) => {
      const key = entityKey(entity);
      seen.add(key);
      const total = this.totals.get(key) ?? { entity, cpu: 0, memory: 0 };
      this.totals.set(key, total);
      total.cpu += cpu * durationMs;
      total.memory += memory * durationMs;
    };
    /** Adds to an entity and to everything it is in. */
    const count = (entity: HistoryEntity, cpu: number, memory: number) => {
      this.loxel.cpu += cpu * durationMs;
      this.loxel.memory += memory * durationMs;
      for (const container of [entity, ...this.containersOf(entity)]) addTo(container, cpu, memory);
    };

    const worktreeOfTerminal = new Map(usage.terminals.map((t) => [t.id, t.worktreePath]));
    const used = worktreesInUse(usage);
    const toolPlace = (path: string | null) => (path !== null && used.has(path) ? path : null);

    for (const process of usage.processes) {
      const own = process.cpuPercent ?? 0;
      const finished = process.finishedCpuPercent ?? 0;
      const entity = entityOf(process, worktreeOfTerminal, toolPlace);
      count(entity, own + finished, process.memoryBytes);
      if (entity.kind !== "terminal" && entity.kind !== "detached") continue;
      const program = programs.get(process.pid);
      if (program !== undefined) addTo({ ...entity, program }, own, process.memoryBytes);
      if (finished > 0) addTo({ ...entity, program: FINISHED_COMMANDS }, finished, 0);
    }
    for (const { name, worktreePath, cpuPercent } of usage.tools) {
      if (!cpuPercent) continue;
      const place = toolPlace(worktreePath);
      count({ kind: "tool", worktreePath: place, name, program: null }, cpuPercent, 0);
    }
    return seen;
  }

  /** What was added since the last call, or null if there was nothing. */
  take(): HistorySample | null {
    const { durationMs, machine, loxel } = this;
    if (durationMs === 0) return null;
    const uses = [...this.totals.values()].map(({ entity, cpu, memory }) => ({
      entity,
      cpu: cpu / durationMs,
      memory: memory / durationMs,
    }));
    const point: HistoryPoint = {
      at: this.at,
      durationMs,
      machineCpu: machine.isCpuKnown ? machine.cpu / durationMs : null,
      loxelCpu: loxel.cpu / durationMs,
      machineMemory: machine.isMemoryKnown ? machine.memory / durationMs : null,
      loxelMemory: loxel.memory / durationMs,
    };
    const seen = [...this.totals.keys()];
    this.clear();
    return { point, uses: withoutLightPrograms(uses), seen };
  }

  /** Drop what was added of a worktree. The sums of all others stay as they are. */
  forgetWorktree(path: string): void {
    for (const [key, { entity }] of this.totals) {
      if (entity.worktreePath === path) this.totals.delete(key);
    }
  }

  clear(): void {
    this.totals = new Map();
    this.durationMs = 0;
    Object.assign(this.machine, { cpu: 0, memory: 0, isCpuKnown: true, isMemoryKnown: true });
    Object.assign(this.loxel, { cpu: 0, memory: 0 });
  }

  /**
   * What still runs of a removed worktree is counted without it, so that nothing of the worktree is
   * written again after its rows were deleted.
   */
  private withoutRemoved(usage: ResourceUsage): ResourceUsage {
    const known = new Map<string, boolean>();
    const inPlace = <T extends { worktreePath: string | null }>(item: T): T => {
      const { worktreePath } = item;
      if (worktreePath === null) return item;
      const isThere = known.get(worktreePath) ?? this.places.exists(worktreePath);
      known.set(worktreePath, isThere);
      return isThere ? item : { ...item, worktreePath: null };
    };
    return {
      ...usage,
      terminals: usage.terminals.map(inPlace),
      tools: usage.tools.map(inPlace),
      processes: usage.processes.map((process) =>
        "worktreePath" in process.owner ? { ...process, owner: inPlace(process.owner) } : process,
      ),
    };
  }

  private containersOf({ kind, worktreePath }: HistoryEntity): HistoryEntity[] {
    const sum = (of: HistoryEntity["kind"], path: string | null): HistoryEntity => ({
      kind: of,
      worktreePath: path,
      name: null,
      program: null,
    });
    // Every one of these has a name or a worktree, or is the sum already.
    if (kind === "detached") return worktreePath === null ? [] : [sum("detached", null)];
    if (kind === "loxel") return [sum("loxel", null)];
    if (worktreePath === null) return [sum(kind === "terminal" ? "worktree" : "loxel", null)];
    const project = this.places.projectOf(worktreePath);
    return [sum("worktree", worktreePath), ...(project === null ? [] : [sum("project", project)])];
  }
}

function entityOf(
  { owner }: ProcessUsage,
  worktreeOfTerminal: ReadonlyMap<string, string | null>,
  toolPlace: (path: string | null) => string | null,
): HistoryEntity {
  switch (owner.kind) {
    case "terminal": {
      const { terminalId } = owner;
      const worktreePath = worktreeOfTerminal.get(terminalId) ?? null;
      return { kind: "terminal", worktreePath, name: terminalId, program: null };
    }
    case "languageServer":
      return { ...owner, program: null };
    case "tool":
      return { ...owner, worktreePath: toolPlace(owner.worktreePath), program: null };
    case "detached":
      return { kind: "detached", worktreePath: owner.worktreePath, name: null, program: null };
    case "loxel":
      // Browser pages are part of the app here. The server cannot tell which are incognito, so
      // nothing about single pages or processes is kept.
      return { kind: "loxel", worktreePath: null, name: owner.part, program: null };
    default: {
      const _exhaustive: never = owner;
      throw new Error(`Unknown owner: ${JSON.stringify(_exhaustive)}`);
    }
  }
}

/** Tools alone do not make a worktree worth a row. As in the live tree, those count for Loxel. */
function worktreesInUse({ terminals, processes }: ResourceUsage): Set<string | null> {
  return new Set([
    ...terminals.map(({ worktreePath }) => worktreePath),
    ...processes.flatMap(({ owner }) =>
      owner.kind === "languageServer" ? [owner.worktreePath] : [],
    ),
  ]);
}

function withoutLightPrograms(uses: readonly EntityUse[]): EntityUse[] {
  const byPlace = Map.groupBy(
    uses.filter(({ entity }) => entity.program !== null),
    ({ entity }) => entityKey({ ...entity, program: null }),
  );
  const kept = new Set<EntityUse>();
  for (const programs of byPlace.values()) {
    const heavy = programs.filter(
      ({ cpu, memory }) => cpu >= MIN_PROGRAM_CPU || memory >= MIN_PROGRAM_MEMORY,
    );
    for (const use of heavy.toSorted((a, b) => b.cpu - a.cpu).slice(0, MAX_PROGRAMS)) kept.add(use);
    for (const use of heavy.toSorted((a, b) => b.memory - a.memory).slice(0, MAX_PROGRAMS)) {
      kept.add(use);
    }
  }
  return uses.filter((use) => use.entity.program === null || kept.has(use));
}
