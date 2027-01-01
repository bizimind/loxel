/** Summaries of measured samples. */

export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) return Number.NaN;
  const sorted = samples.toSorted((a, b) => a - b);
  // Nearest rank: always a value that was measured.
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export const median = (samples: readonly number[]): number => percentile(samples, 50);

/** The rate of `times` in each full second of `ms` from `start`. */
export function ratesPerSecond(times: readonly number[], start: number, ms: number): number[] {
  const rates = new Array<number>(Math.floor(ms / 1000)).fill(0);
  for (const time of times) {
    const second = Math.floor((time - start) / 1000);
    if (second >= 0 && second < rates.length) rates[second]!++;
  }
  return rates;
}
