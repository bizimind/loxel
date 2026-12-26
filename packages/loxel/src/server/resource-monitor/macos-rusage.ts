/** Reads what a process uses on macOS, from the `rusage_info_v4` struct of the kernel. */
import { dlopen, FFIType, ptr } from "bun:ffi";

/** Selects the version of the struct, whose layout never changes. */
const RUSAGE_INFO_V4 = 4;
/** The struct is 296 bytes. The extra room is for safety, since the call does not check the size. */
const RUSAGE_BUFFER_BYTES = 1024;
/** Where the 64-bit fields are, in bytes from the start. See `sys/resource.h`. */
const PHYS_FOOTPRINT_OFFSET = 72;
const DISKIO_BYTESREAD_OFFSET = 144;
const DISKIO_BYTESWRITTEN_OFFSET = 152;

export interface MacUsage {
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
  return dlopen("/usr/lib/libproc.dylib", {
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
}

let symbols: ReturnType<typeof load> | undefined;
const buffer = new Uint8Array(RUSAGE_BUFFER_BYTES);
const view = new DataView(buffer.buffer);
const field = (offset: number) => Number(view.getBigUint64(offset, true));

/** Null if the process has ended or belongs to another user. */
export function readMacUsage(pid: number): MacUsage | null {
  symbols ??= load();
  if (symbols.proc_pid_rusage(pid, RUSAGE_INFO_V4, ptr(buffer)) !== 0) return null;
  return {
    footprintBytes: field(PHYS_FOOTPRINT_OFFSET),
    diskReadBytes: field(DISKIO_BYTESREAD_OFFSET),
    diskWrittenBytes: field(DISKIO_BYTESWRITTEN_OFFSET),
  };
}
