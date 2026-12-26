import { describe, expect, test } from "bun:test";

import {
  type SampledProcess,
  parseLinuxCpu,
  parseLinuxDisk,
  perSecond,
  readCounters,
  readTogether,
  unshownCpuSeconds,
  withEnded,
  withoutFinished,
} from "./process-counters";

const sampled = (parent: number, counters: Partial<SampledProcess> = {}): SampledProcess => ({
  started: 100,
  parent,
  cpuSeconds: 0,
  finishedCpuSeconds: 0,
  disk: null,
  ...counters,
});

test("parseLinuxCpu skips a name with spaces and parentheses", () => {
  const stat = "77 (a) b (c)) S 1 77 77 0 -1 4194560 1 0 0 0 250 50 120 30 20 0 1 0 100";
  expect(parseLinuxCpu(stat)).toEqual({ cpuSeconds: 3, finishedCpuSeconds: 1.5 });
  expect(parseLinuxCpu("")).toMatchObject({ cpuSeconds: null, finishedCpuSeconds: null });
});

test("parseLinuxDisk reads what reached the disk, and nothing from a file it may not read", () => {
  const io =
    "rchar: 900\nwchar: 800\nsyscr: 7\nsyscw: 6\nread_bytes: 4096\nwrite_bytes: 8192\ncancelled_write_bytes: 1\n";
  expect(parseLinuxDisk(io)).toEqual({ read: 4096, written: 8192 });
  expect(parseLinuxDisk("")).toBeNull();
});

test("readCounters gives seconds, whatever the unit of the system", async () => {
  // Enough for a wrong unit, 42 times off on a Mac, to stand out.
  while (process.cpuUsage().user < 200_000);
  const seconds = () => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1e6;
  };
  const least = seconds();
  const { counters } = await readCounters([process.pid]);
  const own = counters.get(process.pid)?.cpuSeconds;
  // Linux counts in steps of 0.01 s, for user and system time apart.
  expect(own).toBeGreaterThan(least - 0.05);
  expect(own).toBeLessThan(seconds() + 0.05);
});

describe("readTogether", () => {
  test("reads again when a child passes its time to its parent meanwhile", async () => {
    const there = new Set([1, 2]);
    const used = new Map([
      [1, sampled(0)],
      [2, sampled(1, { cpuSeconds: 9 })],
    ]);
    const read = (pid: number) => {
      const counters = used.get(pid)!;
      if (pid === 2) {
        // It ends right after it is read, and 1 was read before.
        there.delete(2);
        used.set(1, sampled(0, { finishedCpuSeconds: 9 }));
      }
      return counters;
    };
    const { counters } = await readTogether([1, 2], read, (pid) => there.has(pid));
    expect([...counters]).toEqual([[1, sampled(0, { finishedCpuSeconds: 9 })]]);
  });
});

describe("perSecond", () => {
  const previous = {
    at: 1000,
    listed: new Set([7, 9]),
    processes: new Map([[7, sampled(1, { cpuSeconds: 10 })]]),
  };
  const cpu = (before: typeof previous | null, pid: number, started: number, now: number) =>
    perSecond(before, { pid, started }, now, ({ cpuSeconds }) => cpuSeconds, 3000);

  test("averages what a process used since the last sample", () => {
    expect(cpu(previous, 7, 100, 13)).toBe(1.5);
  });

  test("counts all of a process started since", () => {
    expect(cpu(previous, 8, 200, 1)).toBe(0.5);
    // The number of one that ended.
    expect(cpu(previous, 7, 200, 1)).toBe(0.5);
  });

  test("does not say without a sample of the process, or of the counter", () => {
    expect(cpu(null, 7, 100, 13)).toBeNull();
    expect(cpu(previous, 9, 100, 13)).toBeNull();
    const read = perSecond(previous, { pid: 7, started: 100 }, 5, (p) => p.disk?.read, 3000);
    expect(read).toBeNull();
  });
});

describe("withEnded", () => {
  const disk = (written: number) => ({ read: 1, written });
  const before = new Map([
    [1, sampled(0, { finishedCpuSeconds: 5, disk: disk(10) })],
    [2, sampled(1, { cpuSeconds: 20, finishedCpuSeconds: 7, disk: disk(20) })],
    [3, sampled(2, { cpuSeconds: 40, disk: disk(40) })],
    [4, sampled(1, { cpuSeconds: 80, disk: disk(80) })],
  ]);
  // 2 ended, and another process has the number of 3.
  const now = new Map([
    [1, { started: 100 }],
    [3, { started: 500 }],
    [4, { started: 100 }],
  ]);

  test("adds ended processes to the closest one above that is still there", () => {
    const corrected = withEnded(before, now, true);
    // All they used, also before the monitor was opened, and what 2 had from its own children.
    expect(corrected.get(1)).toMatchObject({
      finishedCpuSeconds: 5 + 20 + 7 + 40,
      disk: { read: 3, written: 70 },
    });
    expect(corrected.get(4)).toEqual(before.get(4)!);
    expect(before.get(1)?.finishedCpuSeconds).toBe(5);
  });

  test("counts an orphan too little rather than twice, as any process above can get it", () => {
    // 3 ended after its parent 2, and 0 or 1 collected it.
    const above = new Map([[0, sampled(-1)], ...before]);
    const there = new Map([[0, { started: 100 }], ...now]);
    expect(withEnded(above, there, true).get(0)?.finishedCpuSeconds).toBe(40);
    expect(withEnded(above, there, true).get(1)?.finishedCpuSeconds).toBe(72);
    // On macOS it moves to the system's first process.
    expect(withEnded(above, there, false).get(0)?.finishedCpuSeconds).toBe(0);
  });

  test("leaves the disk use alone on macOS, which does not pass it on", () => {
    expect(withEnded(before, now, false).get(1)?.disk).toEqual(disk(10));
  });

  test("does not know the use of a process above one that could not be read", () => {
    const unread = new Map([...before, [4, sampled(1, { finishedCpuSeconds: null })]]);
    const corrected = withEnded(unread, new Map([[1, { started: 100 }]]), true);
    expect(corrected.get(1)).toMatchObject({ finishedCpuSeconds: null, disk: null });
  });
});

test("withoutFinished takes off time that is reported elsewhere", () => {
  const before = sampled(0, { finishedCpuSeconds: 5 });
  expect(withoutFinished(before, 2).finishedCpuSeconds).toBe(7);
  expect(withoutFinished(before, null).finishedCpuSeconds).toBeNull();
});

test("unshownCpuSeconds leaves out what the last sample had of a run and of what ended below it", () => {
  const before = new Map([
    [1, sampled(0)],
    // A run of git, a helper it collected, and one that is still there.
    [2, sampled(1, { cpuSeconds: 2, finishedCpuSeconds: 1 })],
    [3, sampled(2, { cpuSeconds: 4 })],
    [4, sampled(2, { cpuSeconds: 8 })],
  ]);
  const now = new Map([1, 4].map((pid) => [pid, { started: 100 }]));
  const ended = [
    { pid: 2, cpuSeconds: 10 },
    { pid: 5, cpuSeconds: 6 },
    { pid: 6, cpuSeconds: null },
  ];
  expect(unshownCpuSeconds(ended, before, now, false)).toEqual([3, 6, null]);
  // What stays for the server's finished commands is the same, taken off in two steps.
  expect(withEnded(before, now, false).get(1)?.finishedCpuSeconds).toBe(7);
});
