import { describe, expect, test } from "bun:test";

import { HISTORY_SLOT_MS, type HistoryPoint } from "@/api/resource-history-model";

import {
  averageShares,
  columnsOf,
  partWithin,
  rangeUntil,
  runsOf,
  slotsBetween,
} from "./history-graph";

const point = (at: number, durationMs: number, machineCpu: number): HistoryPoint => ({
  ...{ at, durationMs, machineCpu, loxelCpu: machineCpu / 2 },
  ...{ machineMemory: null, loxelMemory: 0 },
});
const cpu = ({ machineCpu, loxelCpu }: HistoryPoint) => ({ loxel: loxelCpu, all: machineCpu ?? 0 });

describe("columnsOf", () => {
  test("keeps a short peak that its average hides", () => {
    const points = [point(10, 10, 1), point(20, 10, 0)];
    expect(columnsOf(points, { from: 0, to: 20 }, 1, cpu)).toEqual([
      { loxel: 0.25, all: 0.5, peak: 1 },
    ]);
  });

  test("spreads a point over the columns it covers, and leaves a gap where there is none", () => {
    const points = [point(20, 20, 1), point(50, 10, 0)];
    const columns = columnsOf(points, { from: 0, to: 50 }, 5, cpu);
    expect(columns.map((column) => column && column.all)).toEqual([1, 1, null, null, 0]);
    expect(runsOf(columns).map(({ start, columns: run }) => [start, run.length])).toEqual([
      [0, 2],
      [4, 1],
    ]);
  });

  test("leaves out what is not known", () => {
    expect(averageShares([point(10, 10, 1)], { from: 0, to: 10 }, () => null)).toBeNull();
  });
});

describe("slotsBetween", () => {
  const S = HISTORY_SLOT_MS;
  const range = rangeUntil(10 * S - 1, 10 * S);

  test("covers whole slots, dragged in either direction", () => {
    expect(range).toEqual({ from: 0, to: 10 * S });
    expect(slotsBetween(2.5 * S, 4.1 * S, range)).toEqual({ from: 2 * S, to: 5 * S });
    expect(slotsBetween(4.1 * S, 2.5 * S, range)).toEqual({ from: 2 * S, to: 5 * S });
  });

  test("shrinks as the range moves past it", () => {
    const later = { from: 3 * S, to: 13 * S };
    expect(partWithin({ from: 2 * S, to: 5 * S }, later)).toEqual({ from: 3 * S, to: 5 * S });
    expect(partWithin({ from: 0, to: 3 * S }, later)).toBeNull();
  });

  test("is never empty or outside the range", () => {
    expect(slotsBetween(10 * S, 10 * S, range)).toEqual({ from: 9 * S, to: 10 * S });
    expect(slotsBetween(-S, 0, range)).toEqual({ from: 0, to: S });
  });
});
