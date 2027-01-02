/**
 * Finds which known program (`TERMINAL_PROGRAMS`) runs in each terminal, for the icon of its tab.
 * Nothing tells when a terminal's foreground changes, so it looks every {@link INTERVAL_MS}. It runs
 * in the server rather than in the terminal host, so it also works for terminals in older hosts.
 */
import { type Foreground, type ForegroundProcess, programToShow } from "@/lib/terminal-programs";

import { logger } from "./logger";
import { listMacProcesses, readMacArguments } from "./macos-processes";

const log = logger.child("terminal");

const INTERVAL_MS = 1500;

export interface TerminalProcess extends ForegroundProcess {
  group: number;
  /** The process group in the foreground of its terminal. */
  foregroundGroup: number;
}

interface WatchedTerminal {
  id: string;
  /** Its shell. Null while it starts. */
  pid: number | null;
}

interface TerminalProgramWatcherOptions {
  terminals: () => readonly WatchedTerminal[];
  /** A terminal's program changed. */
  onChange: () => void;
  /** What is in the foreground of the terminals of `shells`, by shell. */
  read?: (shells: ReadonlySet<number>) => Promise<Map<number, Foreground>>;
}

export class TerminalProgramWatcher {
  /** What each terminal shows. */
  private readonly shown = new Map<string, string>();
  /** What the last look found. */
  private found = new Map<string, string>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private isLooking = false;
  private hasFailed = false;

  constructor(private readonly options: TerminalProgramWatcherOptions) {}

  start(): void {
    this.timer ??= setInterval(() => void this.tick(), INTERVAL_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  programOf(terminalId: string): string | null {
    return this.shown.get(terminalId) ?? null;
  }

  private async tick(): Promise<void> {
    if (this.isLooking) return;
    this.isLooking = true;
    try {
      await this.look();
      this.hasFailed = false;
    } catch (error) {
      if (!this.hasFailed) log.warn("Could not find the programs of the terminals", { error });
      this.hasFailed = true;
    } finally {
      this.isLooking = false;
    }
  }

  /**
   * Look once. A program is shown from the second look in a row that finds it, so that short
   * commands do not make the icon flicker. One that ended is removed at once.
   */
  async look(): Promise<void> {
    const terminals = this.options.terminals().flatMap(({ id, pid }) => (pid ? [{ id, pid }] : []));
    if (terminals.length === 0) {
      this.found.clear();
      return;
    }
    const read = this.options.read ?? readForegrounds;
    const foregrounds = await read(new Set(terminals.map(({ pid }) => pid)));

    const before = this.found;
    this.found = new Map();
    let changed = false;
    for (const { id, pid } of terminals) {
      const program = programToShow(foregrounds.get(pid) ?? NOTHING);
      if (program !== null) this.found.set(id, program);
      if (program === this.programOf(id)) continue;
      if (program === null) this.shown.delete(id);
      else if (before.get(id) === program) this.shown.set(id, program);
      else continue;
      changed = true;
    }
    const ids = new Set(terminals.map(({ id }) => id));
    // Also one that is restarting: its new shell runs nothing yet.
    for (const id of this.shown.keys()) {
      if (ids.has(id)) continue;
      this.shown.delete(id);
      changed = true;
    }
    if (changed) this.options.onChange();
  }
}

const NOTHING: Foreground = { leader: 0, processes: [] };

async function readForegrounds(shells: ReadonlySet<number>): Promise<Map<number, Foreground>> {
  const listed = process.platform === "darwin" ? listMacProcesses() : null;
  if (!listed) return foregroundsOf(shells, await listWithPs());
  return new Map(
    [...foregroundsOf(shells, listed)].map(([shell, { leader, processes }]) => [
      shell,
      {
        leader,
        // Another user's process (`sudo`) does not tell its arguments.
        processes: processes.map(({ pid, parent, name }) => ({
          pid,
          parent,
          args: readMacArguments(pid) ?? [name],
        })),
      },
    ]),
  );
}

/**
 * The processes in the foreground group of each shell's terminal. At its prompt a shell is in the
 * foreground itself. Then only it counts, and not the commands that draw the prompt: it can have
 * been replaced by another program (`exec nvim`).
 */
export function foregroundsOf<T extends Omit<TerminalProcess, "args">>(
  shells: ReadonlySet<number>,
  processes: readonly T[],
): Map<number, { leader: number; processes: T[] }> {
  const byGroup = Map.groupBy(processes, ({ group }) => group);
  return new Map(
    processes.flatMap((shell) => {
      const leader = shell.foregroundGroup;
      if (!shells.has(shell.pid) || leader <= 0) return [];
      const inForeground = leader === shell.pid ? [shell] : (byGroup.get(leader) ?? []);
      return [[shell.pid, { leader, processes: inForeground }] as const];
    }),
  );
}

async function listWithPs(): Promise<TerminalProcess[]> {
  const columns = "pid=,ppid=,pgid=,tpgid=,args=";
  const proc = Bun.spawn(["ps", "-A", "-ww", "-o", columns], { stdin: "ignore", stderr: "ignore" });
  const [stdout] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return parsePs(stdout);
}

/** Parses `ps -o pid=,ppid=,pgid=,tpgid=,args=`, which separates arguments with spaces only. */
export function parsePs(stdout: string): TerminalProcess[] {
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(-?\d+)\s+(\S.*?)\s*$/.exec(line);
    if (!match) return [];
    const [pid = 0, parent = 0, group = 0, foregroundGroup = 0] = match.slice(1, 5).map(Number);
    return [{ pid, parent, group, foregroundGroup, args: match[5]!.split(/\s+/) }];
  });
}
