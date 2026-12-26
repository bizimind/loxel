import { describe, expect, test } from "bun:test";

import { PS_ENV, freezeTrees, parseProcessStart } from "@/lib/process-tree";

import { ProcessTreeRecord, endProcessTrees, killProcessTrees } from "./kill-process-tree";

/** Neither gone, nor killed and only waiting to be collected. */
function isRunning(pid: number): boolean {
  const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)]).stdout.toString();
  return state.trim() !== "" && !state.startsWith("Z");
}

async function untilGone(pid: number): Promise<void> {
  while (isRunning(pid)) await Bun.sleep(20);
}

/** The pids a command prints, once it has printed `count` of them. */
async function pidsPrinted(proc: Bun.Subprocess<"ignore", "pipe">, count: number) {
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  while (text.trim().split(/\s+/).length < count || !text.endsWith("\n")) {
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
  }
  return text.trim().split(/\s+/).map(Number);
}

const spawn = (script: string) =>
  Bun.spawn(["/bin/sh", "-c", script], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });

describe("killProcessTrees", () => {
  test("ends every root and what is below it, in another process group too", async () => {
    const first = spawn(`/bin/sleep 1000 & echo $!; wait`);
    const second = spawn(`(set -m; /bin/sleep 1000 & echo $!; wait) & wait`);
    const [firstChild = 0] = await pidsPrinted(first, 1);
    const [secondChild = 0] = await pidsPrinted(second, 1);
    killProcessTrees([first.pid, second.pid]);
    await Promise.all([first.exited, second.exited, untilGone(firstChild), untilGone(secondChild)]);
    expect(first.signalCode).toBe("SIGKILL");
    expect(second.signalCode).toBe("SIGKILL");
  });

  test("ends the tree of a root whose parent has gone", async () => {
    const outer = spawn(`/bin/sh -c '/bin/sleep 1000 & echo $$; echo $!; wait' & exit 0`);
    const [root = 0, child = 0] = await pidsPrinted(outer, 2);
    await outer.exited;
    expect(isRunning(child)).toBe(true);
    killProcessTrees([root]);
    await Promise.all([untilGone(root), untilGone(child)]);
  });

  test("leaves everything else alone, and takes a root that has already ended", async () => {
    const bystander = spawn(`/bin/sleep 1000`);
    const ended = Bun.spawn(["/usr/bin/true"]);
    await ended.exited;
    killProcessTrees([ended.pid]);
    expect(isRunning(bystander.pid)).toBe(true);
    bystander.kill("SIGKILL");
    await bystander.exited;
  });
});

/** When a running process started, as the Resource Monitor names it. */
function startOf(pid: number): number {
  const lstart = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { env: PS_ENV });
  return parseProcessStart(lstart.stdout.toString());
}

test("process start times are the real ones, whatever the time zone", () => {
  const proc = Bun.spawn(["/bin/sleep", "1000"]);
  // To a second, and the time the test takes to get here.
  expect(Math.abs(startOf(proc.pid) - Date.now() / 1000)).toBeLessThan(600);
  proc.kill("SIGKILL");
});

describe("endProcessTrees", () => {
  test("asks a process and what is below it to exit", async () => {
    const root = spawn(`/bin/sleep 1000 & echo $!; wait`);
    const [child = 0] = await pidsPrinted(root, 1);
    await endProcessTrees([{ pid: root.pid, started: startOf(root.pid) }]);
    await root.exited;
    expect(root.signalCode).toBe("SIGTERM");
    expect(isRunning(child)).toBe(false);
  });

  test("stops one that ignores being asked once the grace period is over", async () => {
    const root = spawn(`trap '' TERM; echo $$; while :; do /bin/sleep 0.1; done`);
    await pidsPrinted(root, 1);
    await endProcessTrees([{ pid: root.pid, started: startOf(root.pid) }], 0);
    await root.exited;
    expect(root.signalCode).toBe("SIGKILL");
  });

  test("asks a frozen process too", async () => {
    const root = spawn(
      `trap 'echo bye; exit 0' TERM; echo ready; while :; do /bin/sleep 0.05; done`,
    );
    const reader = root.stdout.getReader();
    await reader.read();
    freezeTrees([root.pid]);
    await endProcessTrees([{ pid: root.pid, started: startOf(root.pid) }]);
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("bye\n");
    expect(await root.exited).toBe(0);
  });

  test("ends a command that starts itself again as it is ended", async () => {
    // Its own process group, as a shell gives a command.
    const respawns = `trap '/bin/sh -c "echo again; exec /bin/sleep 1000" & exit 0' TERM; echo ready; while :; do /bin/sleep 0.05; done`;
    const root = Bun.spawn(["/bin/sh", "-c", respawns], {
      detached: true,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    await pidsPrinted(root, 1);
    await endProcessTrees([{ pid: root.pid, started: startOf(root.pid) }]);
    const left = Bun.spawnSync(["/bin/ps", "-A", "-o", "pgid=,stat="]).stdout.toString();
    const running = left.split("\n").filter((line) => {
      const [group, state = "Z"] = line.trim().split(/\s+/);
      return Number(group) === root.pid && !state.startsWith("Z");
    });
    expect(running).toEqual([]);
  });

  test("leaves a later process with the number alone", async () => {
    // Leading a process group, as a shell's command does.
    const bystander = Bun.spawn(["/bin/sleep", "1000"], { detached: true });
    await endProcessTrees([{ pid: bystander.pid, started: startOf(bystander.pid) - 60 }], 0);
    expect(isRunning(bystander.pid)).toBe(true);
    bystander.kill("SIGKILL");
    await bystander.exited;
  });
});

describe("ProcessTreeRecord", () => {
  test("ends what a root that exited left running, in another process group too", async () => {
    const root = spawn(
      `/bin/sleep 1000 & echo $!; (set -m; /bin/sleep 1000 & echo $!; wait) & wait`,
    );
    const [child = 0, grouped = 0] = await pidsPrinted(root, 2);
    const record = new ProcessTreeRecord(root.pid);
    try {
      await record.record();
      root.kill("SIGKILL");
      await root.exited;
      // A look after the root has gone keeps what the last one found.
      await record.record();
      expect(isRunning(child) && isRunning(grouped)).toBe(true);
      record.killSurvivors();
      await Promise.all([untilGone(child), untilGone(grouped)]);
    } finally {
      record.dispose();
      for (const pid of [child, grouped]) if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  });

  test("ends nothing when it never looked", async () => {
    const root = spawn(`/bin/sleep 1000 & echo $!; wait`);
    const [child = 0] = await pidsPrinted(root, 1);
    const record = new ProcessTreeRecord(root.pid);
    root.kill("SIGKILL");
    await root.exited;
    record.killSurvivors();
    expect(isRunning(child)).toBe(true);
    process.kill(child, "SIGKILL");
  });
});
