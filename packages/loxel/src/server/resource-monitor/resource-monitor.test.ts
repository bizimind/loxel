import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import type { ProcessOwner } from "@/api/resource-usage-model";
import { NO_PROCESS } from "@/test/no-process";

import { killProcessTrees } from "../kill-process-tree";
import { ToolRuns } from "../tool-runs";
import {
  type MonitoredProcesses,
  ResourceMonitor,
  perSecond,
  withEndedDisk,
  withWaiting,
} from "./resource-monitor";

const TERMINAL_ID = "0b0f7a52-6f0e-4a5f-9f51-1f2f7d1a9c11";
/** No Loxel's: these tests can run in a terminal of a real one. */
const SOCKET = "/nowhere/cli.sock";
const WRITTEN_BYTES = 4 * 1024 ** 2;
const started: Bun.Subprocess[] = [];
/** What the shells in `started` started: left running if a test fails between ending the two. */
const children: number[] = [];

function isRunning(pid: number): boolean {
  const state = Bun.spawnSync(["/bin/ps", "-o", "stat=", "-p", String(pid)]).stdout.toString();
  return state.trim() !== "" && !state.startsWith("Z");
}

afterEach(async () => {
  // Their trees: a killed shell would leave what it started running.
  const running = started.filter(({ exitCode, signalCode }) => exitCode === null && !signalCode);
  killProcessTrees(running.map(({ pid }) => pid));
  await Promise.all(started.splice(0).map((proc) => proc.exited));
  for (const pid of children.splice(0)) if (isRunning(pid)) process.kill(pid, "SIGKILL");
});

/** A shell with a `sleep` below it. Resolves to both once the `sleep` runs. */
async function shellWithChild() {
  const shell = Bun.spawn(["/bin/sh", "-c", "sleep 1000 > /dev/null & echo $!; wait"], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });
  started.push(shell);
  const { value } = await shell.stdout.getReader().read();
  const child = Number(new TextDecoder().decode(value));
  children.push(child);
  return { shell, child };
}

function monitorOf(processes: Partial<MonitoredProcesses>, tools?: ToolRuns): ResourceMonitor {
  return new ResourceMonitor(
    () => ({
      app: null,
      server: process.pid,
      terminalHosts: [],
      terminals: [],
      languageServers: [],
      ...processes,
    }),
    SOCKET,
    0,
    tools,
  );
}

async function ownerOf(monitor: ResourceMonitor, pid: number): Promise<ProcessOwner | undefined> {
  const { processes } = await monitor.usage();
  return processes.find((listed) => listed.pid === pid)?.owner;
}

function terminal(pid: number) {
  return { id: TERMINAL_ID, pid, worktreePath: "/w", windowId: null, isShown: false };
}

describe("ResourceMonitor", () => {
  test("reports a terminal's processes with what they use", async () => {
    const { shell, child } = await shellWithChild();
    const usage = await monitorOf({ terminals: [terminal(shell.pid)] }).usage();
    const mine = usage.processes.filter(({ owner }) => owner.kind === "terminal");
    expect(mine.map(({ pid, parent }) => [pid, parent])).toEqual(
      expect.arrayContaining([
        [shell.pid, null],
        [child, shell.pid],
      ]),
    );
    for (const { memoryBytes, cpuPercent } of mine) {
      expect(memoryBytes).toBeGreaterThan(0);
      // Nothing to compare the first sample with.
      expect(cpuPercent).toBeNull();
    }
    // This process, as the server.
    expect(usage.processes.find(({ pid }) => pid === process.pid)?.owner).toEqual({
      kind: "loxel",
      part: "server",
    });
  });

  test("ends only a terminal's processes, with what is below them", async () => {
    const { shell, child } = await shellWithChild();
    const monitor = monitorOf({ terminals: [terminal(shell.pid)] });
    const { processes } = await monitor.usage();
    const identity = (pid: number) => {
      const listed = processes.find((process) => process.pid === pid);
      if (!listed) throw new Error(`Process ${pid} is not listed`);
      return { pid, started: listed.started };
    };
    const { pid, started: at } = identity(shell.pid);
    // Loxel's own, one that is not listed, and an earlier process of the same number.
    expect(monitor.end([identity(process.pid)])).toBe(0);
    expect(monitor.end([{ pid: NO_PROCESS, started: 0 }])).toBe(0);
    expect(monitor.end([{ pid, started: at - 100 }])).toBe(0);
    expect(shell.exitCode).toBeNull();

    expect(monitor.end([identity(shell.pid)])).toBe(1);
    await shell.exited;
    expect(shell.signalCode).toBe("SIGTERM");
    while (isRunning(child)) await Bun.sleep(20);
  });

  test("does not end what Loxel itself runs below", async () => {
    const { shell, child } = await shellWithChild();
    // As if the terminal's shell had started the server.
    const monitor = monitorOf({ server: child, terminals: [terminal(shell.pid)] });
    const { processes } = await monitor.usage();
    const listed = processes.find(({ pid }) => pid === shell.pid);
    expect(monitor.end([{ pid: shell.pid, started: listed?.started ?? 0 }])).toBe(0);
    expect(isRunning(shell.pid)).toBe(true);
  });

  test("gives a running tool to its worktree, and reports the CPU time of ended ones", async () => {
    const { shell, child } = await shellWithChild();
    const tools = new ToolRuns();
    tools.findWorktreesWith((dir) => dir);
    tools.start({ name: "lint", dir: "/w", pid: shell.pid });
    const monitor = monitorOf({}, tools);
    const owner: ProcessOwner = { kind: "tool", name: "lint", worktreePath: "/w" };
    expect(await ownerOf(monitor, shell.pid)).toEqual(owner);
    expect(await ownerOf(monitor, child)).toEqual(owner);

    tools.start({ name: "git", command: "status", dir: "/w", pid: NO_PROCESS })(2);
    const cpuOf = async () =>
      (await monitor.usage()).tools.find(({ name }) => name === "git")?.cpuPercent;
    expect(await cpuOf()).toBeGreaterThan(0);
    expect(await cpuOf()).toBe(0);
  });

  test("still knows what a terminal started once it is no longer below it", async () => {
    const { shell, child } = await shellWithChild();
    const terminals = [terminal(shell.pid)];
    // This process is above the shell, so it cannot stand for the server here.
    const monitored = { app: null, server: 0, terminalHosts: [], terminals, languageServers: [] };
    const monitor = new ResourceMonitor(() => monitored, SOCKET, 0);
    const terminalOwner: ProcessOwner = { kind: "terminal", terminalId: TERMINAL_ID };
    expect(await ownerOf(monitor, child)).toEqual(terminalOwner);

    terminals.length = 0;
    expect(await ownerOf(monitor, child)).toEqual({
      kind: "detached",
      terminalId: TERMINAL_ID,
      worktreePath: "/w",
    });
  });

  test("reports what a process writes to the disk, and not again for its parent", async () => {
    // Not the temporary directory, which some Linux systems keep in memory.
    const dir = await mkdtemp(join("/var/tmp", "loxel-resource-monitor-"));
    try {
      // Each line of input lets the shell go on: write a file, end the writer, end the shell.
      const write = `const fs = require("node:fs");
        const file = fs.openSync("data", "w");
        fs.writeSync(file, Buffer.alloc(${WRITTEN_BYTES}, 1));
        fs.fsyncSync(file);
        console.log("written");
        process.stdin.once("data", () => process.exit());`;
      const script = 'echo ready; read x; "$0" -e "$1"; echo ended; read x';
      const shell = Bun.spawn(["/bin/sh", "-c", script, process.execPath, write], {
        cwd: dir,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
      });
      started.push(shell);
      const output = shell.stdout.getReader();
      const next = async () => new TextDecoder().decode((await output.read()).value).trim();
      const goOn = () => {
        shell.stdin.write("\n");
        return shell.stdin.flush();
      };
      const monitor = monitorOf({ terminals: [terminal(shell.pid)] });
      const written = async () => {
        const { processes } = await monitor.usage();
        const mine = processes.filter(({ owner }) => owner.kind === "terminal");
        return {
          shell: mine.find(({ pid }) => pid === shell.pid)?.disk?.written,
          writer: mine.find(({ pid }) => pid !== shell.pid)?.disk?.written,
        };
      };

      expect(await next()).toBe("ready");
      expect(await written()).toEqual({ shell: undefined, writer: undefined });
      await goOn();
      expect(await next()).toBe("written");
      const during = await written();
      expect(during.shell).toBe(0);
      expect(during.writer).toBeGreaterThan(0);
      await goOn();
      expect(await next()).toBe("ended");
      expect(await written()).toEqual({ shell: 0, writer: undefined });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
    // It starts several processes in a row, which a busy computer does slowly.
  }, 30_000);
});

describe("perSecond", () => {
  const previous = {
    at: 1000,
    listed: new Set([7, 9]),
    processes: new Map([[7, { started: 100, parent: 1, cpuSeconds: 10, disk: null }]]),
  };
  const cpu = (before: typeof previous | null, pid: number, startedAt: number, now: number) =>
    perSecond(before, { pid, started: startedAt }, now, (process) => process.cpuSeconds, 3000);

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

describe("withEndedDisk", () => {
  const sampled = (parent: number, written: number | null) => ({
    started: 100,
    parent,
    cpuSeconds: 0,
    disk: written === null ? null : { read: 1, written },
  });

  test("adds ended processes to the closest one above that still runs", () => {
    const before = new Map([
      [1, sampled(0, 10)],
      [2, sampled(1, 20)],
      [3, sampled(2, 40)],
      [4, sampled(1, 80)],
    ]);
    // 2 ended, and another process has the number of 3.
    const now = new Map([
      [1, { started: 100 }],
      [3, { started: 500 }],
      [4, { started: 100 }],
    ]);
    const corrected = withEndedDisk(before, now);
    expect(corrected.get(1)?.disk).toEqual({ read: 3, written: 70 });
    expect(corrected.get(4)?.disk).toEqual({ read: 1, written: 80 });
    expect(before.get(1)?.disk).toEqual({ read: 1, written: 10 });
  });

  test("keeps the use of a child for a parent that has ended and is not collected yet", () => {
    const first = new Map([
      [1, sampled(0, 10)],
      [2, sampled(1, 20)],
      [3, sampled(2, 40)],
    ]);
    // 3 is gone. 2 has ended too, but 1 has not collected it.
    const listed = new Map([[1, sampled(0, 10)]]);
    const baseline = withEndedDisk(first, new Map([...listed, [2, sampled(1, 20)]]));
    const second = withWaiting(listed, [2], baseline);
    expect(second.get(1)?.disk).toEqual({ read: 1, written: 10 });
    // Now 1 collects 2, and Linux adds the use of both to it.
    const collected = withEndedDisk(second, new Map([[1, { started: 100 }]]));
    expect(collected.get(1)?.disk).toEqual({ read: 3, written: 70 });
  });

  test("does not know the use of a process above one that could not be read", () => {
    const before = new Map([
      [1, sampled(0, 10)],
      [2, sampled(1, null)],
      [3, sampled(1, 40)],
    ]);
    const corrected = withEndedDisk(before, new Map([[1, { started: 100 }]]));
    expect(corrected.get(1)?.disk).toBeNull();
  });
});
