/** Real processes, most ending between two samples. None of these tests sends a signal. */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";

import type { ResourceUsage } from "@/api/resource-usage-model";
import { buildResourceTree } from "@/lib/resource-tree";

import { cpuSecondsOf } from "../git-commands/git-exec";
import { ToolRuns } from "../tool-runs";
import { ResourceMonitor } from "./resource-monitor";

// The tests wait for real processes, which a busy computer runs slowly. This only ends a hung one.
setDefaultTimeout(60_000);

/**
 * Stands for a terminal's shell. It does what each line of its input says, then answers with the
 * number of its last child. It ends with its input, and all of them end after a minute at most.
 */
const SHELL = `
use POSIX ();
$| = 1;
alarm 60;
sub used { my @t = times; $t[0] + $t[1] }
sub burn { my $until = used() + $_[0]; 1 while used() < $until }
sub start { my $run = $_[0]; my $child = fork; return $child if $child; alarm 60; $run->(); POSIX::_exit(0) }
my ($child, $hold);
while (<STDIN>) {
  my ($do, $seconds) = split;
  if ($do eq "burn") { burn($seconds) }
  if ($do eq "run") { $child = start(sub { burn($seconds) }); waitpid $child, 0 }
  if ($do eq "start") {
    pipe my $wait, $hold;
    pipe my $ready, my $tell;
    $child = start(sub { close $hold; burn($seconds); syswrite $tell, "x"; sysread $wait, my $x, 1 });
    sysread $ready, my $x, 1;
  }
  if ($do eq "end") { close $hold; waitpid $child, 0 }
  if ($do eq "leave") { $child = start(sub { burn($seconds) }) }
  if ($do eq "collect") { waitpid $child, 0 }
  if ($do eq "unname") { $0 = "" }
  if ($do eq "ignore") { $SIG{CHLD} = "IGNORE" }
  print(($child // 0) . "\n");
}`;

/** What a child uses in these tests. Starting and ending a process takes far less. */
const SECONDS = 0.6;
const LITTLE = 0.3;

const shells: { close: () => Promise<unknown> }[] = [];
afterEach(() => Promise.all(shells.splice(0).map(({ close }) => close())));

/** With `tools`, the shell is a run of git that the server started, instead of a terminal's. */
function startShell(tools?: ToolRuns) {
  const proc = Bun.spawn(["perl", "-e", SHELL], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "inherit",
  });
  const endRun = tools?.start({ name: "git", dir: "/w", pid: proc.pid });
  if (endRun) void proc.exited.then(() => endRun(cpuSecondsOf(proc)));
  const close = async () => {
    await proc.stdin.end();
    await proc.exited;
  };
  shells.push({ close });
  const output = proc.stdout.getReader();
  /** Resolves to the number of the last child once `line` is done. */
  const tell = async (line: string) => {
    proc.stdin.write(`${line}\n`);
    await proc.stdin.flush();
    return Number(new TextDecoder().decode((await output.read()).value));
  };

  const terminal = { id: "t1", pid: proc.pid, worktreePath: "/w", windowId: null, isShown: false };
  const monitor = new ResourceMonitor(
    () => ({
      app: null,
      server: process.pid,
      terminalHosts: [],
      terminals: tools ? [] : [terminal],
      languageServers: [],
    }),
    "/nowhere/cli.sock",
    0,
    tools,
  );
  let last = { began: 0, ended: 0 };
  /**
   * Takes a sample. Returns the least and the most CPU time the finished commands of a process can
   * have used since the one before. The exact time between the two is not known here. Throws if it
   * was not measured.
   */
  const sample = async () => {
    const began = performance.now();
    const { processes } = await monitor.usage();
    const ended = performance.now();
    const [shortest, longest] = [began - last.ended, ended - last.began];
    last = { began, ended };
    return (pid: number) => {
      const percent = processes.find((listed) => listed.pid === pid)?.finishedCpuPercent;
      if (typeof percent !== "number") throw new Error(`Process ${pid} has no number`);
      return { least: (percent * shortest) / 1e5, most: (percent * longest) / 1e5 };
    };
  };
  return { pid: proc.pid, tell, sample, close, monitor };
}

function isZombie(pid: number): boolean {
  const { stdout } = Bun.spawnSync(["/bin/ps", "-o", "stat=", "-p", String(pid)]);
  return stdout.toString().trim().startsWith("Z");
}

test("counts a command that started and ended between two samples, once", async () => {
  const { pid, tell, sample } = startShell();
  await tell(`run ${SECONDS}`);
  // What finished before the first sample does not count.
  await sample();
  expect((await sample())(pid).least).toBeLessThan(LITTLE);
  await tell(`run ${SECONDS}`);
  const { least, most } = (await sample())(pid);
  expect(most).toBeGreaterThan(SECONDS - 0.05);
  expect(least).toBeLessThan(SECONDS + LITTLE);
  expect((await sample())(pid).least).toBeLessThan(LITTLE);
});

/** All CPU use in the tree, without what the server uses itself, and the part in rows for tools. */
function treeUse(usage: ResourceUsage) {
  const names = { worktrees: [], worktree: () => null, languageServer: () => undefined };
  const tree = buildResourceTree(usage, { names, tabs: [], pages: [], hidden: new Set() });
  const total = tree.reduce((sum, node) => sum + (node.total.cpu ?? 0), 0);
  const server = usage.processes.find(({ pid }) => pid === process.pid)?.cpuPercent ?? 0;
  const tools = usage.tools.reduce((sum, { cpuPercent }) => sum + (cpuPercent ?? 0), 0);
  return { all: total - server, tools };
}

test.each([
  { when: "started and ended between two samples", isSampled: false },
  { when: "was sampled while it ran", isSampled: true },
])("counts a git run once in the whole tree if it $when", async ({ isSampled }) => {
  const tools = new ToolRuns();
  const server = new ResourceMonitor(
    () => ({
      app: null,
      server: process.pid,
      terminalHosts: [],
      terminals: [],
      languageServers: [],
    }),
    "/nowhere/cli.sock",
    0,
    tools,
  );
  let began = performance.now();
  if (!isSampled) await server.usage();
  let sampled = performance.now();
  const { tell, close } = startShell(tools);
  if (isSampled) {
    await tell(`burn ${SECONDS}`);
    began = performance.now();
    await server.usage();
    sampled = performance.now();
  }
  await tell(`burn ${SECONDS}`);
  await tell(`run ${SECONDS}`);
  await close();
  const closed = performance.now();
  const { all, tools: ofTools } = treeUse(await server.usage());
  const ended = performance.now();
  const [shortest, longest] = [(closed - sampled) / 1e5, (ended - began) / 1e5];
  // The row for git has exactly its time.
  const used = 2 * SECONDS;
  expect(ofTools * longest).toBeGreaterThan(used - 0.05);
  expect(ofTools * shortest).toBeLessThan(used + LITTLE);
  // The tree also has the monitor's own `ps`, slow with many processes, but not the time twice.
  expect(all / ofTools).toBeLessThan(2);
  // The next sample has nothing more of it.
  expect(treeUse(await server.usage()).tools).toBe(0);
});

test("does not count again what a command used before the last sample", async () => {
  const { pid, tell, sample } = startShell();
  await tell(`start ${SECONDS}`);
  await sample();
  await tell("end");
  expect((await sample())(pid).least).toBeLessThan(LITTLE);
});

test("does not add a closed terminal to Loxel's server, which started it", async () => {
  const { tell, sample, close } = startShell();
  // Its own time, and that of its finished commands.
  await tell(`burn ${SECONDS}`);
  await tell(`run ${SECONDS}`);
  await sample();
  await close();
  expect((await sample())(process.pid).least).toBeLessThan(SECONDS);
});

test("counts a command its parent collects late, once it does", async () => {
  const { pid, tell, sample } = startShell();
  await sample();
  const child = await tell(`leave ${SECONDS}`);
  while (!isZombie(child)) await Bun.sleep(20);
  expect((await sample())(pid).least).toBeLessThan(LITTLE);
  await tell("collect");
  const { least, most } = (await sample())(pid);
  expect(most).toBeGreaterThan(SECONDS - 0.05);
  expect(least).toBeLessThan(SECONDS + LITTLE);
});

test("leaves out the commands of a process that ignores their end", async () => {
  const { pid, tell, monitor } = startShell();
  await tell("ignore");
  await monitor.usage();
  await tell(`run ${SECONDS}`);
  const { processes } = await monitor.usage();
  // macOS counts them twice, and Linux not at all.
  const expected = process.platform === "darwin" ? null : 0;
  expect(processes.find((listed) => listed.pid === pid)?.finishedCpuPercent).toBe(expected);
});

test("shows nothing of the environment of a process without a name", async () => {
  const { pid, tell, monitor } = startShell();
  await tell("unname");
  const { processes } = await monitor.usage();
  expect(processes.find((listed) => listed.pid === pid)?.command).not.toContain("=");
});
