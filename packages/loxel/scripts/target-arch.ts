/**
 * Target CPU architecture for Loxel build and download scripts. Defaults to `process.arch`, or
 * `LOXEL_TARGET_ARCH` (`arm64` or `x64`) when cross-building macOS x64 on an Apple Silicon runner.
 */

export type TargetArch = "arm64" | "x64";

export function targetArch(): TargetArch {
  const raw = process.env.LOXEL_TARGET_ARCH || process.arch;
  if (raw === "arm64" || raw === "x64") return raw;
  throw new Error(`Unsupported target architecture: ${raw}`);
}

export function isCrossCompiling(): boolean {
  return targetArch() !== process.arch;
}

/** Bun `--target` value when cross-compiling, or null for native builds. */
export function bunCompileTarget(): string | null {
  if (!isCrossCompiling()) return null;
  const os = process.platform === "win32" ? "windows" : process.platform;
  return `bun-${os}-${targetArch()}`;
}

/** Go `GOARCH` value for `arch`. */
export function goArchFor(arch: string): string {
  return arch === "x64" ? "amd64" : arch;
}

/** Go `GOOS` value for `platform`. */
export function goOsFor(platform: string = process.platform): string {
  return platform === "win32" ? "windows" : platform;
}
