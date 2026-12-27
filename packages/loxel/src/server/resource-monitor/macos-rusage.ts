/** Reads what a process uses on macOS, from the `rusage_info_v4` struct of the kernel. */
import { dlopen, FFIType, ptr } from "bun:ffi";

/** Selects the version of the struct, whose layout never changes. */
const RUSAGE_INFO_V4 = 4;
/** The struct is 296 bytes. The extra room is for safety, since the call does not check the size. */
const RUSAGE_BUFFER_BYTES = 1024;
/** Where the 64-bit fields are, in bytes from the start. See `sys/resource.h`. */
const USER_TIME_OFFSET = 16;
const SYSTEM_TIME_OFFSET = 24;
const PHYS_FOOTPRINT_OFFSET = 72;
const CHILD_USER_TIME_OFFSET = 96;
const CHILD_SYSTEM_TIME_OFFSET = 104;
const DISKIO_BYTESREAD_OFFSET = 144;
const DISKIO_BYTESWRITTEN_OFFSET = 152;

export interface MacUsage {
  /** CPU time the process used since it started. It can still be read once it has ended. */
  cpuSeconds: number;
  /**
   * CPU time of the children that ended and that the process collected, and of theirs. It starts
   * over when the process runs another program in its place (`exec`).
   */
  finishedCpuSeconds: number;
  /**
   * The number Activity Monitor shows as memory. Unlike the resident size of `ps`, it includes
   * compressed and swapped memory.
   */
  footprintBytes: number;
  /** Data moved from and to the disk since the process started. */
  diskReadBytes: number;
  diskWrittenBytes: number;
}

function load() {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
    sysctlbyname: {
      args: [FFIType.cstring, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u64],
      returns: FFIType.i32,
    },
  });
  // The kernel counts CPU time in ticks: 24 MHz on Apple Silicon, nanoseconds on Intel.
  // `mach_timebase_info` is wrong for an Intel app on Apple Silicon.
  const frequency = new BigUint64Array(1);
  const size = new BigUint64Array([8n]);
  const name = Buffer.from("hw.tbfrequency\0");
  if (symbols.sysctlbyname(ptr(name), ptr(frequency), ptr(size), null, 0) !== 0) {
    throw new Error("Could not read hw.tbfrequency");
  }
  return { readUsage: symbols.proc_pid_rusage, ticksPerSecond: Number(frequency[0]) };
}

let library: ReturnType<typeof load> | undefined;
const buffer = new Uint8Array(RUSAGE_BUFFER_BYTES);
const view = new DataView(buffer.buffer);
const field = (offset: number) => Number(view.getBigUint64(offset, true));

/** Null if the process is gone or belongs to another user. */
export function readMacUsage(pid: number): MacUsage | null {
  library ??= load();
  const { readUsage, ticksPerSecond } = library;
  if (readUsage(pid, RUSAGE_INFO_V4, ptr(buffer)) !== 0) return null;
  const seconds = (userOffset: number, systemOffset: number) =>
    (field(userOffset) + field(systemOffset)) / ticksPerSecond;
  return {
    cpuSeconds: seconds(USER_TIME_OFFSET, SYSTEM_TIME_OFFSET),
    finishedCpuSeconds: seconds(CHILD_USER_TIME_OFFSET, CHILD_SYSTEM_TIME_OFFSET),
    footprintBytes: field(PHYS_FOOTPRINT_OFFSET),
    diskReadBytes: field(DISKIO_BYTESREAD_OFFSET),
    diskWrittenBytes: field(DISKIO_BYTESWRITTEN_OFFSET),
  };
}
