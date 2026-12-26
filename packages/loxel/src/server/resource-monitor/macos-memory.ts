/**
 * Reads a process's memory footprint on macOS. This is the number Activity Monitor shows. Unlike the
 * resident size of `ps`, it includes compressed and swapped memory.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";

/** Selects the version of the struct, whose layout never changes. */
const RUSAGE_INFO_V4 = 4;
/** The struct is 296 bytes. The extra room is for safety, since the call does not check the size. */
const RUSAGE_BUFFER_BYTES = 1024;
/** The offset of `ri_phys_footprint`: a 16-byte UUID and seven 64-bit fields come before it. */
const PHYS_FOOTPRINT_OFFSET = 72;

function load() {
  return dlopen("/usr/lib/libproc.dylib", {
    proc_pid_rusage: { args: [FFIType.i32, FFIType.i32, FFIType.ptr], returns: FFIType.i32 },
  }).symbols;
}

let symbols: ReturnType<typeof load> | undefined;
const buffer = new Uint8Array(RUSAGE_BUFFER_BYTES);
const view = new DataView(buffer.buffer);

/** The footprint in bytes. Null if the process has ended or belongs to another user. */
export function memoryFootprint(pid: number): number | null {
  symbols ??= load();
  if (symbols.proc_pid_rusage(pid, RUSAGE_INFO_V4, ptr(buffer)) !== 0) return null;
  return Number(view.getBigUint64(PHYS_FOOTPRINT_OFFSET, true));
}
