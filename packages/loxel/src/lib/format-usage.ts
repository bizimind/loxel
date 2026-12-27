/** Formats numbers for the Resource Monitor. */

const UNITS = ["KB", "MB", "GB", "TB"] as const;

/** For example `0 KB`, `280 MB` or `1.6 GB`. */
export function formatBytes(bytes: number): string {
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1000 && unit < UNITS.length - 1) {
    value /= 1024;
    unit++;
  }
  const digits = unit >= 2 && value < 100 ? 1 : 0;
  return `${value.toFixed(digits).replace(/\.0$/, "")} ${UNITS[unit]}`;
}

/** For example `0 KB/s` or `12 MB/s`. */
export function formatRate(bytesPerSecond: number): string {
  return `${formatBytes(bytesPerSecond)}/s`;
}

/** For example `0%`, `3.2%` or `238%`. */
export function formatCpu(percent: number): string {
  return `${percent < 0.05 ? "0" : percent.toFixed(percent < 10 ? 1 : 0)}%`;
}
