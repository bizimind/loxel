import { afterEach, describe, expect, test } from "bun:test";

import type { ProcessOwner } from "@/api/resource-usage-model";
import { NO_PROCESS } from "@/test/no-process";

import { killProcessTrees } from "../kill-process-tree";
import { type MonitoredProcesses, ResourceMonitor, cpuPercent } from "./resource-monitor";

const TERMINAL_ID = "0b0f7a52-6f0e-4a5f-9f51-1f2f7d1a9c11";
/** No Loxel's: these tests can run in a terminal of a real one. */
const SOCKET = "/nowhere/cli.sock";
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

function monitorOf(processes: Partial<MonitoredProcesses>): ResourceMonitor {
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
});

describe("cpuPercent", () => {
  const previous = {
    at: 1000,
    listed: new Set([7, 9]),
    processes: new Map([[7, { started: 100, cpuSeconds: 10 }]]),
  };

  test("averages what a process used since the last sample", () => {
    expect(cpuPercent(previous, { pid: 7, started: 100, cpuSeconds: 13 }, 3000)).toBe(150);
  });

  test("counts all of a process started since", () => {
    expect(cpuPercent(previous, { pid: 8, started: 200, cpuSeconds: 1 }, 3000)).toBe(50);
    // The number of one that ended.
    expect(cpuPercent(previous, { pid: 7, started: 200, cpuSeconds: 1 }, 3000)).toBe(50);
  });

  test("does not say without a sample of the process", () => {
    expect(cpuPercent(null, { pid: 7, started: 100, cpuSeconds: 13 }, 3000)).toBeNull();
    expect(cpuPercent(previous, { pid: 9, started: 100, cpuSeconds: 13 }, 3000)).toBeNull();
  });
});
