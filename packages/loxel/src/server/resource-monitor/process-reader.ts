/**
 * Reads the system's processes for the Resource Monitor. All processes are listed, but the details
 * are only read for the ones Loxel runs.
 */
import { readFile } from "node:fs/promises";

import { PS_ENV, isStoppedState, parseProcessStart } from "@/lib/process-tree";

import { readMacUsage } from "./macos-rusage";

/** Only extreme command lines are longer. They are cut, and marked so that a copy shows it. */
const MAX_COMMAND_LENGTH = 10_000;

export function limitCommand(command: string): string {
  return command.length > MAX_COMMAND_LENGTH ? `${command.slice(0, MAX_COMMAND_LENGTH)}…` : command;
}
/** The flag in `ps` for a process that does not collect its children (`P_NOCLDWAIT`). */
const MACOS_DISCARDS_CHILDREN = 0x4000_0000;

/** The name of a process that emptied its own command line. */
const NO_NAME = "(no name)";

export interface ListedProcess {
  pid: number;
  parent: number;
  /** When it started, in seconds since the epoch. */
  started: number;
  /** Its terminal device (`ttys012`, `pts/3`), or null. */
  tty: string | null;
  residentBytes: number;
  /** Stopped by a signal: frozen, or suspended with Ctrl+Z. */
  stopped: boolean;
  /** Has ended, but its parent has not collected it yet. */
  zombie: boolean;
  name: string;
}

export interface ProcessDetails {
  command: string;
  memoryBytes: number;
  /** Only on macOS, where `ps` can read the CPU time of another user's process and Loxel cannot. */
  psCpuSeconds?: number;
  /** It ignores the end of its children. macOS then counts their CPU time twice. */
  discardsChildren: boolean;
}

/** The terminal a process was started in, from its environment variables. */
export interface TerminalMarker {
  terminalId: string;
  worktreePath: string | null;
}

async function ps(args: readonly string[]): Promise<string> {
  const proc = Bun.spawn(["ps", ...args], { env: PS_ENV, stdin: "ignore", stderr: "ignore" });
  // The exit code is ignored. It is non-zero if one of several processes has ended.
  const [stdout] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return stdout;
}

export function parseProcessList(stdout: string): ListedProcess[] {
  return stdout.split("\n").flatMap((line) => {
    // The command comes last because it can contain spaces. A program can also make it empty. `lstart` is always five words.
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)(?:\s+(\S.*))?\s*$/.exec(
        line,
      );
    if (!match) return [];
    const [, pid, parent, state = "", tty = "", kilobytes, lstart = "", command = ""] = match;
    return [
      {
        pid: Number(pid),
        parent: Number(parent),
        started: parseProcessStart(lstart),
        tty: /^\?+$|^-$/.test(tty) ? null : tty,
        residentBytes: Number(kilobytes) * 1024,
        stopped: isStoppedState(state),
        // Linux shows a process as `Zl` if only its first thread has ended. It is still running.
        zombie: state.startsWith("Z") && !state.includes("l"),
        // macOS prints a path. The name of a login shell starts with a dash.
        name: (command.trim().split("/").pop() ?? command).replace(/^-/, "") || NO_NAME,
      },
    ];
  });
}

export async function listAllProcesses(): Promise<ListedProcess[]> {
  return parseProcessList(await ps(["-A", "-o", "pid=,ppid=,stat=,tty=,rss=,lstart=,comm="]));
}

/** A `ps` CPU time in seconds: `[[days-]hours:]minutes:seconds[.hundredths]`. */
export function parseCpuTime(time: string): number {
  const [clock = "", days = "0"] = time.split("-").toReversed();
  return clock.split(":").reduce((total, part) => total * 60 + Number(part), 0) + +days * 86_400;
}

/** The details of `processes` by pid. Processes that have ended are left out. */
export function readProcessDetails(
  processes: readonly ListedProcess[],
): Promise<Map<number, ProcessDetails>> {
  if (processes.length === 0) return Promise.resolve(new Map());
  return process.platform === "darwin" ? readMacDetails(processes) : readLinuxDetails(processes);
}

async function readMacDetails(
  processes: readonly ListedProcess[],
): Promise<Map<number, ProcessDetails>> {
  const pids = processes.map(({ pid }) => pid).join(",");
  const stdout = await ps(["-ww", "-o", "pid=,time=,flags=,command=", "-p", pids]);
  const listed = new Map(processes.map((process) => [process.pid, process]));
  const details = new Map<number, ProcessDetails>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\S+)\s+([0-9a-f]+)(?:\s+(\S.*))?\s*$/.exec(line);
    if (!match) continue;
    const [, number, time = "", flags = "", command = ""] = match;
    const pid = Number(number);
    details.set(pid, {
      // For a process without a name, `ps` prints part of its environment, which can hold secrets.
      command: listed.get(pid)?.name === NO_NAME ? "" : limitCommand(command),
      memoryBytes: readMacUsage(pid)?.footprintBytes ?? listed.get(pid)?.residentBytes ?? 0,
      psCpuSeconds: parseCpuTime(time),
      discardsChildren: (Number.parseInt(flags, 16) & MACOS_DISCARDS_CHILDREN) !== 0,
    });
  }
  return details;
}

async function readLinuxDetails(
  processes: readonly ListedProcess[],
): Promise<Map<number, ProcessDetails>> {
  const read = await Promise.all(
    processes.map(async ({ pid, name, residentBytes }) => {
      try {
        const [status, cmdline] = await Promise.all([
          readFile(`/proc/${pid}/status`, "utf8"),
          readFile(`/proc/${pid}/cmdline`, "utf8"),
        ]);
        const command = cmdline.replaceAll("\0", " ").trim();
        const details: ProcessDetails = {
          command: limitCommand(command || name),
          memoryBytes: parseLinuxMemory(status) ?? residentBytes,
          discardsChildren: false,
        };
        return [[pid, details] as const];
      } catch {
        // It has ended.
        return [];
      }
    }),
  );
  return new Map(read.flat());
}

/**
 * Parses `/proc/<pid>/status`. Counts the memory the process allocated, including swapped memory.
 * Files it has mapped are not counted, because processes share them.
 */
export function parseLinuxMemory(status: string): number | null {
  const kilobytes = (field: string) => {
    const [, value] = new RegExp(String.raw`^${field}:\s+(\d+) kB$`, "m").exec(status) ?? [];
    return value === undefined ? null : Number(value);
  };
  const allocated = kilobytes("RssAnon");
  return allocated === null ? null : (allocated + (kilobytes("VmSwap") ?? 0)) * 1024;
}

const ENV_TERMINAL_ID = /(?:^|\s)LOXEL_TERMINAL_ID=([0-9a-f-]{36})(?=\s|$)/;
/** The path ends at the next variable, because it can contain spaces. */
const ENV_WORKTREE = /(?:^|\s)LOXEL_WORKTREE=(\/.*?)(?=\s[A-Za-z_][A-Za-z0-9_]*=|\s*$)/;

/**
 * Finds the terminal in an environment printed as `NAME=value` words. Returns null if it is not a
 * terminal of the Loxel at `socketPath`. Several Loxels can run at once, and one must not claim the
 * processes of another.
 */
export function parseTerminalMarker(
  environment: string,
  socketPath: string,
): TerminalMarker | null {
  if (!` ${environment} `.includes(` LOXEL_SOCKET=${socketPath} `)) return null;
  const [, terminalId] = ENV_TERMINAL_ID.exec(environment) ?? [];
  if (!terminalId) return null;
  return { terminalId, worktreePath: ENV_WORKTREE.exec(environment)?.[1] ?? null };
}

/**
 * Reads the terminal each process was started in from its environment. Environments hold secrets, so
 * nothing else is kept. macOS hides the environment of its own programs, so they are never found.
 */
export async function readTerminalMarkers(
  pids: readonly number[],
  socketPath: string,
): Promise<Map<number, TerminalMarker>> {
  const markers = new Map<number, TerminalMarker>();
  if (pids.length === 0) return markers;
  if (process.platform === "darwin") {
    const stdout = await ps(["-E", "-ww", "-o", "pid=,command=", "-p", pids.join(",")]);
    for (const line of stdout.split("\n")) {
      const marker = parseTerminalMarker(line, socketPath);
      if (marker) markers.set(Number.parseInt(line, 10), marker);
    }
    return markers;
  }
  await Promise.all(
    pids.map(async (pid) => {
      const environment = await readFile(`/proc/${pid}/environ`, "utf8").catch(() => "");
      const marker = parseTerminalMarker(environment.replaceAll("\0", " ").trim(), socketPath);
      if (marker) markers.set(pid, marker);
    }),
  );
  return markers;
}
