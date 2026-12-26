/** Turns the points of the Resource Monitor's history into the columns of its graphs. */
import { HISTORY_SLOT_MS, type HistoryPoint } from "@/api/resource-history-model";
import type { TimeRange } from "@/queries/use-resource-history";

/** The measured value of a graph, for Loxel and for the whole computer, as shares from 0 to 1. */
interface Shares {
  loxel: number;
  /** Includes Loxel. */
  all: number;
}

export interface GraphColumn extends Shares {
  /** The highest sample of the whole computer in it, since a short one disappears in an average. */
  peak: number;
}

/** The value of a graph at a point. Null if it is not known. */
export type SharesOf = (point: HistoryPoint) => Shares | null;

/** The averages over the recorded time in `range`. Null if nothing was recorded. */
export function averageShares(
  points: readonly HistoryPoint[],
  { from, to }: TimeRange,
  sharesOf: SharesOf,
): GraphColumn | null {
  return columnsOf(points, { from, to }, 1, sharesOf)[0] ?? null;
}

/** `count` columns of the same length for `range`. One is null where nothing was recorded. */
export function columnsOf(
  points: readonly HistoryPoint[],
  { from, to }: TimeRange,
  count: number,
  sharesOf: SharesOf,
): (GraphColumn | null)[] {
  const width = (to - from) / count;
  const sums = Array.from({ length: count }, () => ({ ms: 0, loxel: 0, all: 0, peak: 0 }));
  for (const point of points) {
    const shares = sharesOf(point);
    const start = Math.max(from, point.at - point.durationMs);
    const end = Math.min(to, point.at);
    if (!shares || end <= start) continue;
    const last = Math.min(count - 1, Math.floor((end - from) / width));
    for (let index = Math.floor((start - from) / width); index <= last; index++) {
      const sum = sums[index];
      const left = from + index * width;
      const ms = Math.min(end, left + width) - Math.max(start, left);
      if (!sum || ms <= 0) continue;
      sum.ms += ms;
      sum.loxel += shares.loxel * ms;
      sum.all += shares.all * ms;
      sum.peak = Math.max(sum.peak, shares.all);
    }
  }
  return sums.map(({ ms, loxel, all, peak }) =>
    ms === 0 ? null : { loxel: loxel / ms, all: all / ms, peak },
  );
}

/** Groups columns next to each other, split by gaps. `start` is the index of the first. */
export function runsOf(
  columns: readonly (GraphColumn | null)[],
): { start: number; columns: GraphColumn[] }[] {
  const runs: { start: number; columns: GraphColumn[] }[] = [];
  let run: GraphColumn[] | null = null;
  for (const [start, column] of columns.entries()) {
    if (!column) {
      run = null;
      continue;
    }
    if (!run) runs.push({ start, columns: (run = []) });
    run.push(column);
  }
  return runs;
}

/** The last `durationMs` up to now, ending with the slot that is being recorded. */
export function rangeUntil(now: number, durationMs: number): TimeRange {
  const to = Math.ceil(now / HISTORY_SLOT_MS) * HISTORY_SLOT_MS;
  return { from: to - durationMs, to };
}

/** The slots between two times within `range`, at least one. The times can be in either order. */
export function slotsBetween(a: number, b: number, range: TimeRange): TimeRange {
  const from = Math.max(range.from, Math.floor(Math.min(a, b) / HISTORY_SLOT_MS) * HISTORY_SLOT_MS);
  const to = Math.min(range.to, Math.ceil(Math.max(a, b) / HISTORY_SLOT_MS) * HISTORY_SLOT_MS);
  const start = Math.min(from, range.to - HISTORY_SLOT_MS);
  return { from: start, to: Math.max(to, start + HISTORY_SLOT_MS) };
}

/** The part of `selection` that `range` still covers as it moves on. Null if there is none. */
export function partWithin(selection: TimeRange, range: TimeRange): TimeRange | null {
  const from = Math.max(selection.from, range.from);
  const to = Math.min(selection.to, range.to);
  return to > from ? { from, to } : null;
}

/** Times in `range` for the axis, at whole multiples of `stepMs` in local time. */
export function ticksIn({ from, to }: TimeRange, stepMs: number): number[] {
  const offset = new Date(from).getTimezoneOffset() * 60_000;
  const first = Math.ceil((from - offset) / stepMs) * stepMs + offset;
  const ticks: number[] = [];
  for (let at = first; at <= to; at += stepMs) ticks.push(at);
  return ticks;
}
