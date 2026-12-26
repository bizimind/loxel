import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  FINISHED_COMMANDS,
  HISTORY_KEPT_MS,
  HISTORY_SAMPLE_MS,
  HISTORY_SLOT_MS,
  type HistoryUsageRow,
} from "@/api/resource-history-model";
import type { ProcessOwner, ProcessUsage, ResourceUsage } from "@/api/resource-usage-model";

import { HistoryDb } from "./history-db";
import { type MonitorSample, programName } from "./history-sample";
import { ResourceHistory } from "./resource-history";

const MB = 1024 ** 2;
const TASK = "/repo/.worktrees/task";
const TERMINAL: ProcessOwner = { kind: "terminal", terminalId: "t1" };

/** A time at the start of a slot, a little ago. */
const START = Math.floor(Date.now() / HISTORY_SLOT_MS) * HISTORY_SLOT_MS - 4 * HISTORY_SLOT_MS;

let dir: string;
let path: string;
let history: ResourceHistory;
/** What the monitor measures at the next tick. */
let next: MonitorSample | null;
const removed = new Set<string>();

function open(): ResourceHistory {
  const opened: ResourceHistory = new ResourceHistory({
    path,
    sample: () => {
      if (next) opened.add(next);
      return Promise.resolve();
    },
    places: {
      projectOf: (worktree) => (worktree.startsWith("/repo/") ? "/repo" : null),
      exists: (worktree) => !removed.has(worktree),
    },
  });
  opened.setEnabled(true);
  return opened;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "resource-history-"));
  path = join(dir, "history.db");
  next = null;
  removed.clear();
  history = open();
});

afterEach(() => {
  history.close();
  rmSync(dir, { recursive: true, force: true });
});

let lastPid = 0;
function proc(
  name: string,
  owner: ProcessOwner,
  cpuPercent: number,
  memoryBytes = 0,
  finishedCpuPercent = 0,
): ProcessUsage {
  return {
    pid: ++lastPid,
    started: 1,
    parent: null,
    name,
    command: `${name} --token=hunter2`,
    owner,
    cpuPercent,
    finishedCpuPercent,
    memoryBytes,
    disk: null,
  };
}

function sampleOf(
  at: number,
  processes: ProcessUsage[],
  { tools = [], durationMs = HISTORY_SAMPLE_MS }: Partial<ResourceUsage & MonitorSample> = {},
): MonitorSample {
  const ofTerminals = processes.some(({ owner }) => owner.kind === "terminal");
  const terminal = {
    ...{ id: "t1", worktreePath: TASK, windowId: null, isShown: true },
    ...{ lastActiveAt: null, isFrozen: false },
  };
  return {
    at,
    durationMs,
    programs: new Map(processes.map(({ pid, name }) => [pid, name])),
    usage: {
      machine: {
        cpuPercent: 50,
        cores: 10,
        memoryUsedBytes: 100 * MB,
        memoryTotalBytes: 200 * MB,
        swapUsedBytes: 0,
      },
      processes,
      terminals: ofTerminals ? [terminal] : [],
      tools,
    },
  };
}

async function record(sample: MonitorSample) {
  next = sample;
  await history.tick();
}

const all = () => history.usage(START, Date.now()).rows;
const find = (rows: readonly HistoryUsageRow[], wanted: Partial<HistoryUsageRow>) =>
  rows.find((row) =>
    Object.entries({ program: null, ...wanted }).every(
      ([key, value]) => row[key as keyof HistoryUsageRow] === value,
    ),
  );

describe("ResourceHistory", () => {
  test("keeps the average and the peak of a terminal and all it is in", async () => {
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 300, 100 * MB)]));
    await record(sampleOf(START + 60_000, [proc("bun", TERMINAL, 0, 300 * MB)]));
    const use = { cpu: 150, cpuPeak: 300, memory: 200 * MB, memoryPeak: 300 * MB };
    expect(find(all(), { kind: "terminal", name: "t1" })).toMatchObject(use);
    expect(find(all(), { kind: "terminal", program: "bun" })).toMatchObject(use);
    expect(find(all(), { kind: "worktree", worktreePath: TASK })).toMatchObject(use);
    expect(find(all(), { kind: "project", worktreePath: "/repo" })).toMatchObject(use);
  });

  test("averages over the recorded time, whatever ran in it", async () => {
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 100)]));
    await record(sampleOf(START + HISTORY_SLOT_MS + 30_000, []));
    expect(find(all(), { kind: "terminal" })).toMatchObject({ cpu: 50, cpuPeak: 100 });
    const first = history.usage(START, START + HISTORY_SLOT_MS).rows;
    expect(find(first, { kind: "terminal" })).toMatchObject({ cpu: 100 });
    expect(history.usage(START + HISTORY_SLOT_MS, START + 2 * HISTORY_SLOT_MS).rows).toEqual([]);
  });

  test("tells what still runs from what has ended", async () => {
    await record(sampleOf(START + 30_000, [proc("a", TERMINAL, 9), proc("b", TERMINAL, 9)]));
    await record(sampleOf(START + 60_000, [proc("a", TERMINAL, 0)]));
    // Still running, although too light now to be kept.
    expect(find(all(), { program: "a" })?.endedAt).toBeNull();
    expect(find(all(), { program: "b" })?.endedAt).toBe(START + 30_000);
    expect(find(all(), { kind: "terminal" })?.endedAt).toBeNull();
    // It ended when it was last seen, not when it was last heavy.
    await record(sampleOf(START + 90_000, []));
    expect(find(all(), { program: "a" })?.endedAt).toBe(START + 60_000);
    expect(find(all(), { kind: "terminal" })?.endedAt).toBe(START + 60_000);
  });

  test("keeps the CPU of commands that ended apart from what started them", async () => {
    await record(sampleOf(START + 30_000, [proc("zsh", TERMINAL, 2, 0, 200)]));
    expect(find(all(), { kind: "terminal" })?.cpu).toBeCloseTo(202);
    expect(find(all(), { program: "zsh" })?.cpu).toBeCloseTo(2);
    expect(find(all(), { program: FINISHED_COMMANDS })?.cpu).toBeCloseTo(200);
  });

  test("adds up the short samples of an open monitor before it takes a peak", async () => {
    const short = { durationMs: 1000 };
    history.add(sampleOf(START + 1000, [proc("bun", TERMINAL, 1000)], short));
    await record(sampleOf(START + 10_000, [proc("bun", TERMINAL, 0)], { durationMs: 9000 }));
    expect(find(all(), { kind: "terminal" })?.cpuPeak).toBeCloseTo(100);
  });

  test("is still there after a restart", async () => {
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 10)]));
    history.close();
    history = open();
    expect(find(all(), { kind: "terminal" })).toMatchObject({ cpu: 10, endedAt: null });
    expect(history.timeline().points).toMatchObject([
      { at: START + 30_000, durationMs: HISTORY_SAMPLE_MS, machineCpu: 50, loxelCpu: 10 },
    ]);
  });

  test("deletes what is too old, and everything when it is turned off", async () => {
    await record(sampleOf(Date.now() - HISTORY_KEPT_MS - 2 * HISTORY_SLOT_MS, []));
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 10)]));
    expect(history.usage(1, START).rows).toEqual([]);
    expect(existsSync(path)).toBe(true);
    history.setEnabled(false);
    for (const file of [path, `${path}-wal`, `${path}-shm`]) expect(existsSync(file)).toBe(false);
    await record(sampleOf(START + 60_000, [proc("bun", TERMINAL, 10)]));
    expect(existsSync(path)).toBe(false);
    history.setEnabled(true);
    expect(all()).toEqual([]);
  });

  test("forgets a worktree that was removed", async () => {
    const server: ProcessOwner = {
      kind: "languageServer",
      name: "ts-lsp",
      worktreePath: "/repo/b",
    };
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 10), proc("tsc", server, 5)]));
    expect(history.worktreePaths().toSorted()).toEqual(["/repo", TASK, "/repo/b"].toSorted());
    history.forgetWorktree(TASK);
    expect(all().some(({ worktreePath }) => worktreePath === TASK)).toBe(false);
    expect(find(all(), { kind: "languageServer" })?.cpu).toBe(5);
  });

  test("removing a worktree costs the others nothing", async () => {
    const server: ProcessOwner = {
      kind: "languageServer",
      name: "ts-lsp",
      worktreePath: "/repo/b",
    };
    history.add(sampleOf(START + 29_000, [proc("tsc", server, 0)], { durationMs: 29_000 }));
    history.forgetWorktree(TASK);
    await record(sampleOf(START + 30_000, [proc("tsc", server, 300)], { durationMs: 1000 }));
    expect(find(all(), { kind: "languageServer" })?.cpuPeak).toBeCloseTo(10);
  });

  test("keeps the history of a worktree that is renamed", async () => {
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 10)]));
    history.moveWorktree(TASK, "/repo/new");
    expect(history.worktreePaths().toSorted()).toEqual(["/repo", "/repo/new"]);
    expect(find(all(), { kind: "terminal", worktreePath: "/repo/new" })).toMatchObject({
      name: "t1",
      cpu: 10,
      endedAt: START + 30_000,
    });
  });

  test("starts again when its file is broken", async () => {
    history.close();
    writeFileSync(path, "not a database, ".repeat(100));
    history = open();
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 10)]));
    expect(find(all(), { kind: "terminal" })?.cpu).toBe(10);
  });

  test("starts again when its file has the tables of another version", async () => {
    history.close();
    rmSync(path);
    const old = new Database(path);
    old.exec("CREATE TABLE entities (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE)");
    old.close();
    history = open();
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 10)]));
    expect(find(all(), { kind: "terminal" })?.cpu).toBe(10);
  });

  test("keeps uses apart after a write failed", () => {
    const db = new HistoryDb(join(dir, "failing.db"));
    const point = {
      durationMs: 1000,
      machineCpu: 1,
      loxelCpu: 1,
      machineMemory: 1,
      loxelMemory: 1,
    };
    const use = (name: string, cpu: number) => ({
      entity: { kind: "terminal" as const, worktreePath: TASK, name, program: null },
      cpu,
      memory: 0,
    });
    const write = (at: number, uses: ReturnType<typeof use>[]) =>
      db.write({ point: { at, ...point }, uses, seen: [] });
    // SQLite stores NaN as null, which the column does not allow.
    expect(() => write(START + 1000, [use("a", 1), use("bad", Number.NaN)])).toThrow();
    write(START + 2000, [use("b", 5)]);
    write(START + 3000, [use("a", 7)]);
    const uses = db.uses(START, START + HISTORY_SLOT_MS);
    db.close();
    expect(Object.fromEntries(uses.map((u) => [u.name, u.cpuPeak]))).toEqual({ a: 7, b: 5 });
  });

  test("names what outlives its worktree, but not the worktree", async () => {
    const leftover: ProcessOwner = { kind: "detached", terminalId: "t1", worktreePath: TASK };
    const sample = (at: number) =>
      sampleOf(at, [proc("bun", TERMINAL, 10), proc("python3", leftover, 100)]);
    await record(sample(START + 30_000));
    history.add(sample(START + 45_000));
    removed.add(TASK);
    history.forgetWorktree(TASK);
    await record(sample(START + 60_000));
    expect(history.worktreePaths()).toEqual(["/repo"]);
    // What it used in the 30 seconds before the removal went with the worktree.
    expect(find(all(), { kind: "detached", program: "python3" })?.cpuPeak).toBe(50);
  });

  test("writes no command line, and nothing about the app's single processes", async () => {
    const app: ProcessOwner = { kind: "loxel", part: "app" };
    await record(
      sampleOf(START + 30_000, [proc("Renderer", app, 90, 900 * MB), proc("bun", TERMINAL, 9)]),
    );
    expect(find(all(), { kind: "loxel", name: "app" })?.cpu).toBe(90);
    history.close();
    const written = readFileSync(path, "latin1");
    expect(written).toContain("bun");
    expect(written).not.toContain("hunter2");
    expect(written).not.toContain("Renderer");
  });

  test("counts tools for Loxel in worktrees where nothing else runs", async () => {
    const tool = { name: "git", runs: 1, commands: [], cpuPercent: 4 };
    const tools = [
      { ...tool, worktreePath: TASK },
      { ...tool, worktreePath: "/repo/idle" },
    ];
    await record(sampleOf(START + 30_000, [proc("bun", TERMINAL, 10)], { tools }));
    expect(find(all(), { kind: "tool", worktreePath: TASK })?.cpu).toBe(4);
    expect(find(all(), { kind: "tool", worktreePath: null })?.cpu).toBe(4);
    expect(find(all(), { worktreePath: "/repo/idle" })).toBeUndefined();
  });
});

describe("programName", () => {
  test.each([
    ["node", "node", "node"],
    // Claude Code's file is named after its version.
    ["2.1.358", "claude", "claude"],
    // macOS cuts names to 16 bytes.
    ["rust-analyzer-pr", "rust-analyzer-proc-macro-srv", "rust-analyzer-proc-macro-srv"],
    // A process can write anything in its own name.
    ["node", "node server.js --token=hunter2", "node"],
    ["postgres", "hunter2", "postgres"],
    ["2.1.358", "claude --resume secret", "2.1.358"],
    // Linux, where the name can only come from the process if its file cannot be read.
    [null, "bash", "bash"],
    [null, "npm run deploy-", "(unknown)"],
  ])("%s, which calls itself %s, is %s", (fileName, ownName, expected) => {
    expect(programName(fileName, ownName)).toBe(expected);
  });
});
