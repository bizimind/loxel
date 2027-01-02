/**
 * Reads the system's processes for the Resource Monitor. All processes are listed, but the details
 * are only read for the ones Loxel runs.
 */
import { readFile, readlink } from "node:fs/promises";
import { basename } from "node:path";

import { PS_ENV, isStoppedState, parseProcessStart } from "@/lib/process-tree";
import { identifyProgram } from "@/lib/terminal-programs";

import {
  MACOS_DISCARDS_CHILDREN,
  listMacProcesses,
  readMacArguments,
  readMacEnvironment,
} from "../macos-processes";
import { readMacUsage } from "./macos-rusage";

/** Only extreme command lines are longer. They are cut, and marked so that a copy shows it. */
const MAX_COMMAND_LENGTH = 10_000;

export function limitCommand(command: string): string {
  return command.length > MAX_COMMAND_LENGTH ? `${command.slice(0, MAX_COMMAND_LENGTH)}…` : command;
}

/** The name of a process that emptied its own command line. */
const NO_NAME = "(no name)";

export interface ListedProcess {
  pid: number;
  parent: number;
  /** When it started, in seconds since the epoch. */
  started: number;
  /** Its terminal device (`ttys012`, `pts/3`), or null. */
  tty: string | null;
  /** Stopped by a signal: frozen, or suspended with Ctrl+Z. */
  stopped: boolean;
  /** Has ended, but its parent has not collected it yet. */
  zombie: boolean;
  /** It ignores the end of its children. macOS then counts their CPU time twice. */
  discardsChildren: boolean;
  /** On macOS it can be cut to 16 bytes. The one in {@link ProcessDetails} is whole. */
  name: string;
  /** The process may have written `name` itself, so it can hold anything, such as arguments. */
  isNameUnsafe?: boolean;
}

interface PsProcess extends ListedProcess {
  residentBytes: number;
}

export interface ProcessDetails {
  name: string;
  /** The name of its program's file. Only on Linux, and if it can be read. */
  fileName?: string;
  command: string;
  /** The known program it is. Found here, since `command` does not tell where arguments end. */
  program?: string;
  memoryBytes: number;
  /** Only for another user's process on macOS, whose CPU time `ps` can read and Loxel cannot. */
  psCpuSeconds?: number;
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

/** `command` starts with the program: a path on macOS. The name of a login shell starts with a dash. */
function nameOf(command: string): string {
  return (command.trim().split("/").pop() ?? command).replace(/^-/, "") || NO_NAME;
}

const LIST_COLUMNS = "pid=,ppid=,stat=,tty=,rss=,flags=,lstart=,comm=";

/** Parses what `ps` prints for {@link LIST_COLUMNS}. */
export function parseProcessList(stdout: string): PsProcess[] {
  return stdout.split("\n").flatMap((line) => {
    // The command comes last because it can contain spaces. A program can also make it empty. `lstart` is always five words.
    const match =
      /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+)\s+([0-9a-f]+)\s+(\S+\s+\S+\s+\S+\s+\S+\s+\S+)(?:\s+(\S.*))?\s*$/.exec(
        line,
      );
    if (!match) return [];
    const [, pid, parent, state = "", tty = "", kilobytes, flags = "", lstart = "", command = ""] =
      match;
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
        // Linux never prints this flag.
        discardsChildren: (Number.parseInt(flags, 16) & MACOS_DISCARDS_CHILDREN) !== 0,
        name: nameOf(command),
      },
    ];
  });
}

export async function listAllProcesses(): Promise<ListedProcess[]> {
  if (process.platform === "darwin") {
    const processes = listMacProcesses();
    if (processes) return processes;
  }
  const processes = parseProcessList(await ps(["-A", "-o", LIST_COLUMNS]));
  return processes.map((process) => ({ ...process, isNameUnsafe: true }));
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
  const details = new Map<number, ProcessDetails>();
  const refused: number[] = [];
  for (const { pid } of processes) {
    const usage = readMacUsage(pid);
    const args = readMacArguments(pid);
    if (!usage || !args) {
      refused.push(pid);
      continue;
    }
    details.set(pid, {
      name: nameOf(args[0] ?? ""),
      command: limitCommand(args.join(" ").trim()),
      program: identifyProgram(args),
      memoryBytes: usage.footprintBytes,
    });
  }
  if (refused.length === 0) return details;
  return new Map([...details, ...(await readDetailsWithPs(refused))]);
}

/** For processes of other users, which only `ps` can read. */
async function readDetailsWithPs(pids: readonly number[]): Promise<Map<number, ProcessDetails>> {
  const [list, commands] = await Promise.all([
    ps(["-o", LIST_COLUMNS, "-p", pids.join(",")]),
    ps(["-ww", "-o", "pid=,time=,command=", "-p", pids.join(",")]),
  ]);
  const listed = new Map(parseProcessList(list).map((process) => [process.pid, process]));
  const details = new Map<number, ProcessDetails>();
  for (const line of commands.split("\n")) {
    const match = /^\s*(\d+)\s+(\S+)(?:\s+(\S.*))?\s*$/.exec(line);
    if (!match) continue;
    const [, number, time = "", command = ""] = match;
    const pid = Number(number);
    const process = listed.get(pid);
    if (!process) continue;
    details.set(pid, {
      name: process.name,
      // For a process without a name, `ps` prints part of its environment, which can hold secrets.
      command: process.name === NO_NAME ? "" : limitCommand(command),
      program: process.name === NO_NAME ? undefined : identifyProgram(command.split(" ")),
      memoryBytes: process.residentBytes,
      psCpuSeconds: parseCpuTime(time),
    });
  }
  return details;
}

/** The file name in a `/proc/<pid>/exe` link. Linux marks a file that was replaced since. */
export function linuxFileName(link: string): string {
  return basename(link.replace(/ \(deleted\)$/, ""));
}

async function readLinuxDetails(
  processes: readonly ListedProcess[],
): Promise<Map<number, ProcessDetails>> {
  const read = await Promise.all(
    processes.map(async ({ pid, name }) => {
      try {
        const [status, cmdline, file] = await Promise.all([
          readFile(`/proc/${pid}/status`, "utf8"),
          readFile(`/proc/${pid}/cmdline`, "utf8"),
          // Not allowed for some processes.
          readlink(`/proc/${pid}/exe`).catch(() => null),
        ]);
        const command = cmdline.replaceAll("\0", " ").trim();
        const details: ProcessDetails = {
          name,
          ...(file === null ? {} : { fileName: linuxFileName(file) }),
          command: limitCommand(command || name),
          program: identifyProgram(cmdline.split("\0")),
          memoryBytes: parseLinuxMemory(status),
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
 * Files it has mapped are not counted, because processes share them. If the system does not tell them
 * apart, the resident size is used. The kernel's own threads have neither.
 */
export function parseLinuxMemory(status: string): number {
  const kilobytes = (field: string) => {
    const [, value] = new RegExp(String.raw`^${field}:\s+(\d+) kB$`, "m").exec(status) ?? [];
    return value === undefined ? undefined : Number(value);
  };
  const allocated = kilobytes("RssAnon") ?? kilobytes("VmRSS") ?? 0;
  return (allocated + (kilobytes("VmSwap") ?? 0)) * 1024;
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
    const refused: number[] = [];
    for (const pid of pids) {
      const environment = readMacEnvironment(pid);
      if (environment === null) refused.push(pid);
      const marker = environment && parseTerminalMarker(environment, socketPath);
      if (marker) markers.set(pid, marker);
    }
    if (refused.length === 0) return markers;
    const stdout = await ps(["-E", "-ww", "-o", "pid=,command=", "-p", refused.join(",")]);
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
