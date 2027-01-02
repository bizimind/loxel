/**
 * Lists processes on macOS with `sysctl`, which `ps` uses too, but without starting a program. Every
 * function returns null if the system does not answer as expected, and the caller then asks `ps`.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { statSync } from "node:fs";

import { logger } from "./logger";

const log = logger.child("server");

/** See `sys/sysctl.h`. */
const CTL_KERN = 1;
const KERN_PROC = 14;
const KERN_PROC_ALL = 0;
const KERN_PROCARGS2 = 49;

/** The size of `struct kinfo_proc`, and where its fields are, in bytes from the start. */
const ENTRY_BYTES = 648;
const START_SECONDS_OFFSET = 0;
const FLAGS_OFFSET = 32;
const STATE_OFFSET = 36;
const PID_OFFSET = 40;
const NAME_OFFSET = 243;
const NAME_BYTES = 17;
const PARENT_OFFSET = 560;
const GROUP_OFFSET = 564;
const TTY_OFFSET = 572;
const FOREGROUND_GROUP_OFFSET = 576;

/** Values of the state and of the flags. See `sys/proc.h`. */
const STATE_STOPPED = 4;
const STATE_ZOMBIE = 5;
/** The flag of a process that does not collect its children (`P_NOCLDWAIT`). */
export const MACOS_DISCARDS_CHILDREN = 0x4000_0000;

/** macOS allows 8000 processes on most computers. */
const MAX_PROCESSES = 16_000;
/** The most that arguments and environment can take (`kern.argmax`). A larger buffer is refused. */
const ARGUMENTS_BUFFER_BYTES = 1024 * 1024;
/** The arguments start at a multiple of this, counted from the start of the program's path. */
const ARGUMENTS_ALIGNMENT = 8;

export interface MacProcess {
  pid: number;
  parent: number;
  group: number;
  /** The process group in the foreground of its terminal. Not positive if it has none. */
  foregroundGroup: number;
  /** In whole seconds since the epoch, as `ps` prints it. */
  started: number;
  tty: string | null;
  stopped: boolean;
  zombie: boolean;
  discardsChildren: boolean;
  /** The file name of the program, cut to 16 bytes. */
  name: string;
}

const decoder = new TextDecoder();

function load() {
  try {
    const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
      sysctl: {
        args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
        returns: FFIType.i32,
      },
    });
    return symbols.sysctl;
  } catch {
    return null;
  }
}

let sysctl: ReturnType<typeof load> | undefined;
let processesBuffer: Uint8Array | undefined;
const query = new Int32Array(3);
const size = new BigUint64Array(1);
const argumentsBuffer = new Uint8Array(ARGUMENTS_BUFFER_BYTES);

/** The part of `buffer` that the system filled. It never writes past the end, and fails instead. */
function read(name: readonly [number, number, number], buffer: Uint8Array): Uint8Array | null {
  if (sysctl === undefined) sysctl = load();
  if (!sysctl) return null;
  query.set(name);
  size[0] = BigInt(buffer.byteLength);
  if (sysctl(ptr(query), query.length, ptr(buffer), ptr(size), null, 0) !== 0) return null;
  const length = Number(size[0]);
  return length > 0 && length <= buffer.byteLength ? buffer.subarray(0, length) : null;
}

let hasListingFailed = false;

/**
 * All processes of the system, also those of other users. Never only some of them: the system fails
 * if they do not fit.
 */
export function listMacProcesses(): MacProcess[] | null {
  processesBuffer ??= new Uint8Array(MAX_PROCESSES * ENTRY_BYTES);
  const entries = read([CTL_KERN, KERN_PROC, KERN_PROC_ALL], processesBuffer);
  const processes = entries && parseMacProcesses(entries, terminalDevice);
  // This process is always there. If it is not, the entries are not what they should be.
  if (processes?.some(({ pid }) => pid === process.pid)) return processes;
  if (!hasListingFailed) log.warn("Could not list processes with sysctl, so ps is used");
  hasListingFailed = true;
  return null;
}

/** Parses an array of `struct kinfo_proc`. */
export function parseMacProcesses(
  entries: Uint8Array,
  ttyOf: (device: number) => string | null,
): MacProcess[] | null {
  if (entries.byteLength % ENTRY_BYTES !== 0) return null;
  const processes: MacProcess[] = [];
  for (let at = 0; at < entries.byteLength; at += ENTRY_BYTES) {
    const entry = new DataView(entries.buffer, entries.byteOffset + at, ENTRY_BYTES);
    const pid = entry.getInt32(PID_OFFSET, true);
    // The kernel itself, which `ps` does not list.
    if (pid <= 0) continue;
    const state = entry.getUint8(STATE_OFFSET);
    const name = entries.subarray(at + NAME_OFFSET, at + NAME_OFFSET + NAME_BYTES);
    processes.push({
      pid,
      parent: entry.getInt32(PARENT_OFFSET, true),
      group: entry.getInt32(GROUP_OFFSET, true),
      foregroundGroup: entry.getInt32(FOREGROUND_GROUP_OFFSET, true),
      started: Number(entry.getBigInt64(START_SECONDS_OFFSET, true)),
      tty: ttyOf(entry.getInt32(TTY_OFFSET, true)),
      stopped: state === STATE_STOPPED,
      zombie: state === STATE_ZOMBIE,
      discardsChildren: (entry.getInt32(FLAGS_OFFSET, true) & MACOS_DISCARDS_CHILDREN) !== 0,
      name: decoder.decode(name.subarray(0, endOfString(name, 0))),
    });
  }
  return processes;
}

const NO_DEVICE = -1;
const terminalDevices = new Map<number, string>();

/** The name of a terminal's device in `/dev`. Null for other devices, such as the console. */
function terminalDevice(device: number): string | null {
  if (device === NO_DEVICE) return null;
  const known = terminalDevices.get(device);
  if (known) return known;
  // The low 24 bits are the number of the terminal.
  const name = `ttys${String(device & 0xff_ffff).padStart(3, "0")}`;
  if (statSync(`/dev/${name}`, { throwIfNoEntry: false })?.rdev !== device) return null;
  terminalDevices.set(device, name);
  return name;
}

/** The arguments a process was started with. Null for one of another user, or one that has ended. */
export function readMacArguments(pid: number): string[] | null {
  return readProcess(pid, (parsed) => parsed.arguments);
}

/**
 * The environment of a process as `NAME=value` words. It is empty for macOS' own programs, whose
 * environment the system hides. Null for a process of another user, or one that has ended.
 */
export function readMacEnvironment(pid: number): string | null {
  return readProcess(pid, (parsed) => parsed.environment().join(" "));
}

function readProcess<T>(pid: number, pick: (parsed: ParsedArguments) => T): T | null {
  const bytes = read([CTL_KERN, KERN_PROCARGS2, pid], argumentsBuffer);
  if (!bytes) return null;
  const parsed = parseMacArguments(bytes);
  const picked = parsed && pick(parsed);
  // An environment can hold secrets, so it does not stay in the buffer.
  bytes.fill(0);
  return picked;
}

interface ParsedArguments {
  arguments: string[];
  /** Reads the `NAME=value` strings. Only when asked, because they can hold secrets. */
  environment: () => string[];
}

/**
 * Parses what `KERN_PROCARGS2` returns: the number of arguments, the path of the program, zero bytes
 * up to a multiple of 8, the arguments, and the environment.
 *
 * A process can empty its first argument. So the arguments are taken from where they must start, not
 * from the first byte that is not zero, which could then be in the environment.
 */
export function parseMacArguments(bytes: Uint8Array): ParsedArguments | null {
  const pathStart = Int32Array.BYTES_PER_ELEMENT;
  if (bytes.byteLength <= pathStart) return null;
  const count = new DataView(bytes.buffer, bytes.byteOffset).getInt32(0, true);
  const pathBytes = endOfString(bytes, pathStart) + 1 - pathStart;
  let at = pathStart + Math.ceil(pathBytes / ARGUMENTS_ALIGNMENT) * ARGUMENTS_ALIGNMENT;
  if (count < 0 || bytes.subarray(pathStart + pathBytes, at).some((byte) => byte !== 0)) {
    return null;
  }
  const found: string[] = [];
  while (found.length < count && at < bytes.byteLength) {
    const end = endOfString(bytes, at);
    found.push(decoder.decode(bytes.subarray(at, end)));
    at = end + 1;
  }
  return { arguments: found, environment: () => parseEnvironment(bytes.subarray(at)) };
}

/** Zero bytes can come first, where a process shortened its arguments. */
function parseEnvironment(bytes: Uint8Array): string[] {
  const start = bytes.findIndex((byte) => byte !== 0);
  if (start === -1) return [];
  const strings = decoder.decode(bytes.subarray(start)).split("\0");
  // An empty string ends the environment. The system's own strings follow it.
  const end = strings.indexOf("");
  return end === -1 ? strings : strings.slice(0, end);
}

/** Where the string at `start` ends: at a zero byte, or at the end of `bytes`. */
function endOfString(bytes: Uint8Array, start: number): number {
  const end = bytes.indexOf(0, start);
  return end === -1 ? bytes.byteLength : end;
}
