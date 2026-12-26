/**
 * The system's processes as trees, and freezing and resuming one. The server and the terminal host
 * both use it, so it imports nothing from either.
 */

/** How many times to look for processes started while the ones found so far were being frozen. */
const MAX_FREEZE_ROUNDS = 5;

/** The system's `ps` whatever `PATH` holds: each process's number, parent, group, state and start. */
const PS_COMMAND = ["ps", "-A", "-o", "pid=,ppid=,pgid=,stat=,lstart="];
/** The environment for `ps`. UTC makes the start times independent of the time zone. */
export const PS_ENV = { PATH: "/bin:/usr/bin", TZ: "UTC" } as const;
const PS_OPTIONS = { env: PS_ENV, stdin: "ignore", stderr: "ignore" } as const;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface ProcessEntry {
  parent: number;
  group: number;
  zombie: boolean;
  /** Stopped by a signal: frozen, or suspended with Ctrl+Z. */
  stopped: boolean;
  /** When it started, in seconds, which tells it from a later process given the same number. */
  started: number;
}
export type ProcessTable = ReadonlyMap<number, ProcessEntry>;

/** A start time `ps` printed with {@link PS_ENV} (`Tue Nov  3 22:01:13 2026`), in seconds, or NaN. */
export function parseProcessStart(lstart: string): number {
  const match = /^\w+\s+(\w+)\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d+)$/.exec(lstart.trim());
  if (!match) return Number.NaN;
  const [, month = "", day, hours, minutes, seconds, year] = match;
  const fields = [year, day, hours, minutes, seconds].map(Number);
  const [y = 0, d = 0, h = 0, m = 0, sec = 0] = fields;
  return Date.UTC(y, MONTHS.indexOf(month), d, h, m, sec) / 1000;
}

/**
 * Whether two `ps` start times are the same process's. Within a second: procps can work its start
 * times out from the uptime, which moves the second between runs.
 */
export function sameStart(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1;
}

/** Whether a `stat` of `ps` is a stopped process's. Linux prints `t` for one held by a debugger. */
export function isStoppedState(state: string): boolean {
  return state.startsWith("T");
}

export function parseProcesses(stdout: string): Map<number, ProcessEntry> {
  const processes = new Map<number, ProcessEntry>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S.*)$/.exec(line);
    if (!match) continue;
    const [, pid, parent, group, state = "", lstart = ""] = match;
    processes.set(Number(pid), {
      parent: Number(parent),
      group: Number(group),
      zombie: state.startsWith("Z"),
      stopped: isStoppedState(state),
      started: parseProcessStart(lstart),
    });
  }
  return processes;
}

/** Every process, or none if `ps` fails. It blocks for a few milliseconds. */
export function listProcesses(): Map<number, ProcessEntry> {
  try {
    const { stdout, success } = Bun.spawnSync(PS_COMMAND, PS_OPTIONS);
    return success ? parseProcesses(stdout.toString()) : new Map();
  } catch {
    // There is no `ps`.
    return new Map();
  }
}

/** Every process. Rejects if `ps` fails, or if it leaves out this one, which is always there. */
export async function listProcessesAsync(): Promise<Map<number, ProcessEntry>> {
  const ps = Bun.spawn(PS_COMMAND, { ...PS_OPTIONS, stdout: "pipe" });
  const [stdout, exitCode] = await Promise.all([new Response(ps.stdout).text(), ps.exited]);
  if (exitCode !== 0) throw new Error(`ps exited with code ${exitCode}`);
  const processes = parseProcesses(stdout);
  if (!processes.has(process.pid)) throw new Error("ps did not list this process");
  return processes;
}

/** Everything below `roots`, each process after its parent. */
export function descendantsOf(roots: readonly number[], processes: ProcessTable): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, { parent }] of processes) {
    children.set(parent, [...(children.get(parent) ?? []), pid]);
  }
  const found: number[] = [];
  const queue = [...roots];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const child of children.get(next) ?? []) {
      found.push(child);
      queue.push(child);
    }
  }
  return found;
}

export function signalIfAlive(pid: number, signal: NodeJS.Signals): void {
  // 1 is the system's first process. 0 and below name whole groups of processes.
  if (pid <= 1) return;
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

/**
 * Stop each root and everything below it. A parent is stopped before its children: a shell that
 * sees its program stop takes the terminal back, as after Ctrl+Z. `isComplete` is false if `ps`
 * failed, and then `frozen` is only what was found before.
 */
export function freezeTrees(roots: readonly number[]): {
  frozen: ReadonlySet<number>;
  isComplete: boolean;
} {
  if (roots.some((pid) => pid <= 1)) throw new Error("Not the root of a tree to freeze");
  const frozen = new Set<number>(roots);
  for (const root of roots) signalIfAlive(root, "SIGSTOP");
  for (let round = 0; round < MAX_FREEZE_ROUNDS; round++) {
    const processes = listProcesses();
    if (processes.size === 0) return { frozen, isComplete: false };
    const fresh = descendantsOf(roots, processes).filter((pid) => !frozen.has(pid));
    if (fresh.length === 0) break;
    for (const pid of fresh) {
      signalIfAlive(pid, "SIGSTOP");
      frozen.add(pid);
    }
  }
  return { frozen, isComplete: true };
}

/**
 * Let everything at or below `roots` run again, except `suspended`. Children go first, so a shell
 * never sees its program stopped. Running ones get the signal too: on a busy computer a process can
 * still have its stop waiting, which this cancels.
 */
export function resumeTrees(
  roots: readonly number[],
  suspended: readonly { pid: number; started: number }[] = [],
  processes: ProcessTable = listProcesses(),
): void {
  // Everything is below the system's first process.
  if (roots.some((pid) => pid <= 1)) throw new Error("Not the root of a tree to resume");
  for (const pid of [...roots, ...descendantsOf(roots, processes)].toReversed()) {
    const entry = processes.get(pid);
    if (!entry) continue;
    if (suspended.some((job) => job.pid === pid && sameStart(job.started, entry.started))) continue;
    signalIfAlive(pid, "SIGCONT");
  }
}
