import { describe, expect, test } from "bun:test";

import { NO_PROCESS } from "@/test/no-process";

import { ToolRuns } from "./tool-runs";

const NONE = new Set<number>();
const WORKTREE = "/repo/task";

function runsAt(start = 0) {
  const clock = { ms: start };
  const runs = new ToolRuns(() => clock.ms);
  runs.findWorktreesWith((dir) => (dir.startsWith(WORKTREE) ? WORKTREE : null));
  const git = (command: string, dir = WORKTREE) =>
    runs.start({ name: "git", command, dir, pid: NO_PROCESS });
  return { clock, runs, git };
}

describe("ToolRuns", () => {
  test("counts runs per tool and worktree, and per subcommand", () => {
    const { runs, git } = runsAt();
    git("log")(0);
    git("status")(0);
    git("status", `${WORKTREE}/src`)(0);
    git("status", "/elsewhere")(0);
    expect(runs.sample(NONE)).toEqual([
      {
        name: "git",
        worktreePath: WORKTREE,
        runs: 3,
        commands: [
          { name: "status", runs: 2 },
          { name: "log", runs: 1 },
        ],
        cpuSeconds: 0,
      },
      {
        name: "git",
        worktreePath: null,
        runs: 1,
        commands: [{ name: "status", runs: 1 }],
        cpuSeconds: 0,
      },
    ]);
  });

  test("keeps the last minute only", () => {
    const { clock, runs, git } = runsAt(1_000_000);
    git("status")(0);
    clock.ms += 30_000;
    git("status")(0);
    expect(runs.sample(NONE)).toMatchObject([{ runs: 2 }]);
    clock.ms += 30_000;
    expect(runs.sample(NONE)).toMatchObject([{ runs: 1 }]);
    clock.ms += 30_000;
    expect(runs.sample(NONE)).toEqual([]);
  });

  test("reports CPU time once", () => {
    const { runs, git } = runsAt();
    git("status")(0.5);
    git("log")(0.25);
    expect(runs.sample(NONE)).toMatchObject([{ cpuSeconds: 0.75 }]);
    expect(runs.sample(NONE)).toMatchObject([{ runs: 2, cpuSeconds: 0 }]);
  });

  test("leaves out the CPU time of a run whose process was sampled", () => {
    const { runs, git } = runsAt();
    const end = git("fetch");
    expect(runs.runningTools()).toMatchObject([{ name: "git", worktreePath: WORKTREE }]);
    runs.sample(new Set([NO_PROCESS]));
    end(9);
    expect(runs.runningTools()).toEqual([]);
    expect(runs.sample(NONE)).toMatchObject([{ runs: 1, cpuSeconds: 0 }]);
  });

  test.each([
    { has: "has", sampled: new Set([NO_PROCESS]), cpuSeconds: 0 },
    { has: "misses", sampled: NONE, cpuSeconds: 2 },
  ])("a run that ends during a sample that $has it counts once", ({ sampled, cpuSeconds }) => {
    const { runs, git } = runsAt();
    const end = git("status");
    runs.runningTools();
    end(2);
    expect(runs.sample(sampled)).toMatchObject([{ runs: 1, cpuSeconds }]);
    expect(runs.sample(NONE)).toMatchObject([{ cpuSeconds: 0 }]);
  });

  test("a run that ends does not hide a later one with its process number", () => {
    const { runs, git } = runsAt();
    const end = git("fetch");
    git("status");
    end(0);
    expect(runs.runningTools()).toMatchObject([{ command: "status" }]);
  });
});
