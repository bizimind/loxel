import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { createNoopLogger } from "@/api/log-entry-model";
import { descendantsOf, freezeTrees, listProcesses } from "@/lib/process-tree";
import { InProcessTerminalHost } from "@/terminal-host";
import { until } from "@/test/until";

import { killProcessTrees } from "./kill-process-tree";
import type { TerminalSink } from "./terminal-fanout";
import { TerminalManager } from "./terminal-manager";

/** This process runs the shells, so it stands for the terminal host. */
const LOXEL = { terminalHosts: [process.pid], others: [] };

const originalShell = process.env.SHELL;
const shells: number[] = [];

beforeEach(() => {
  process.env.SHELL = "/bin/sh";
});

afterEach(() => {
  process.env.SHELL = originalShell;
  const processes = listProcesses();
  // Only what is still this process's: an ended shell's number can be reused.
  killProcessTrees(shells.splice(0).filter((pid) => processes.get(pid)?.parent === process.pid));
});

function createManager(host: InProcessTerminalHost, onSessionsChanged = () => {}) {
  return new TerminalManager(host, {
    isSequenceEnabled: () => false,
    onNotification: () => {},
    onExit: () => {},
    toolchainEnvs: [],
    onSessionsChanged,
  });
}

/**
 * A command that says when it runs. Before that, what is below the shell can be from its startup
 * files. `n` tells it from the other commands of the terminal.
 */
const announced = (command: string, n = 1) =>
  `/bin/sh -c 'echo ready-$((${n}+100)); exec ${command}'`;
const announcement = (n = 1) => `ready-${n + 100}`;

/** A terminal running `program`, in a manager of its own. */
async function openTerminal(program: string) {
  const command = announced(program);
  const host = new InProcessTerminalHost({ log: createNoopLogger() });
  let changes = 0;
  const manager = createManager(host, () => changes++);
  const id = crypto.randomUUID();
  const decoder = new TextDecoder();
  let output = "";
  const sink: TerminalSink = {
    sendState: ({ snapshot }) => (output += snapshot ?? ""),
    sendOutput: ({ data }) => (output += decoder.decode(data)),
    sendExit: () => {},
    sendNotice: () => {},
    sendSize: () => {},
  };
  await manager.attach(id, sink, { cols: 80, rows: 24, cwd: "/tmp", command });
  const pid = manager.running()[0]?.pid;
  if (!pid) throw new Error("The shell has not started");
  shells.push(pid);
  await until(() => output.includes(announcement()));
  return {
    host,
    manager,
    id,
    pid,
    output: () => output,
    changes: () => changes,
    type: (text: string) => manager.write(id, sink, new TextEncoder().encode(text)),
    below: () => descendantsOf([pid], listProcesses()),
  };
}

const isStopped = (pid: number) => listProcesses().get(pid)?.stopped;
const isGone = (pid: number) => listProcesses().get(pid)?.zombie ?? true;
const isFrozen = (manager: TerminalManager) => manager.running()[0]?.isFrozen;

describe("freezing a terminal", () => {
  test("stops the shell and its program, drops input, and resumes with the program in front", async () => {
    const terminal = await openTerminal("/bin/cat");
    const { manager, id, pid } = terminal;
    const [cat = 0] = terminal.below();
    const changes = terminal.changes();

    expect(manager.freeze(id, LOXEL)).toBeNull();
    await until(() => isStopped(pid) === true && isStopped(cat) === true);
    expect(isFrozen(manager)).toBe(true);
    expect(terminal.changes()).toBe(changes + 1);
    // The Ctrl+C would end cat once it is resumed.
    terminal.type("\x03while-frozen\n");

    expect(manager.resume(id)).toBe(true);
    expect(isFrozen(manager)).toBe(false);
    terminal.type("after\n");
    // Typed once and printed once by cat, so cat still runs and has the terminal.
    await until(() => terminal.output().split("after").length === 3);
    expect(terminal.below()).toEqual([cat]);
    expect(terminal.output()).not.toContain("while-frozen");
    expect(terminal.output()).not.toMatch(/stopped|suspended/i);
  });

  test("leaves a job suspended with Ctrl+Z suspended", async () => {
    const terminal = await openTerminal("/bin/sleep 1000");
    const { host, manager, id } = terminal;
    const [job = 0] = terminal.below();
    terminal.type("\x1a");
    await until(() => isStopped(job) === true);
    terminal.type(`${announced("/bin/cat", 2)}\n`);
    await until(() => terminal.output().includes(announcement(2)));
    const cat = terminal.below().find((pid) => pid !== job) ?? 0;

    expect(manager.freeze(id, LOXEL)).toBeNull();
    await until(() => isStopped(cat) === true);
    // The next server learns it from the host.
    const next = createManager(host);
    next.adopt(await host.list());
    expect(isFrozen(next)).toBe(true);
    next.resume(id);
    await until(() => isStopped(cat) === false);
    expect(isStopped(job)).toBe(true);
    expect(next.get(id)?.meta).toEqual({ worktreePath: null, cwd: "/tmp" });
  });

  test("closing a frozen terminal ends everything in it", async () => {
    const terminal = await openTerminal("/bin/sleep 1000");
    const all = [terminal.pid, ...terminal.below()];
    terminal.manager.freeze(terminal.id, LOXEL);
    terminal.manager.destroy(terminal.id);
    await until(() => all.every(isGone));
  });

  test("a host that ends its sessions without a server ends frozen ones too", async () => {
    const terminal = await openTerminal("/bin/sleep 1000");
    const all = [terminal.pid, ...terminal.below()];
    terminal.manager.freeze(terminal.id, LOXEL);
    terminal.host.destroyAll();
    await until(() => all.every(isGone));
  });

  test("does not freeze what Loxel itself runs below, nor a process that is no shell of a host", async () => {
    const terminal = await openTerminal("/bin/sleep 1000");
    const { manager, id, pid } = terminal;
    expect(manager.freeze(id, { ...LOXEL, others: terminal.below() })).toBe("runs_loxel");
    expect(manager.freeze(id, { terminalHosts: [1], others: [] })).toBe("not_running");
    expect(manager.freeze(crypto.randomUUID(), LOXEL)).toBe("not_running");
    expect(isStopped(pid)).toBe(false);
  });

  test("notices a shell that something else stopped, and trusts the processes over an old sample", async () => {
    const terminal = await openTerminal("/bin/sleep 1000");
    const { manager, id, pid } = terminal;
    freezeTrees([pid]);
    await until(() => isStopped(pid) === true);
    manager.checkFrozen([{ id, isFrozen: true }]);
    expect(isFrozen(manager)).toBe(true);
    // A sample from before it was frozen.
    manager.checkFrozen([{ id, isFrozen: false }]);
    expect(isFrozen(manager)).toBe(true);
  });
});
