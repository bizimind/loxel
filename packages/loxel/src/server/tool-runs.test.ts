import { describe, expect, test } from "bun:test";

import { NO_PROCESS } from "@/test/no-process";

import { MAX_SAMPLE_GAP_MS, ToolRuns } from "./tool-runs";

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
    expect(runs.counts()).toEqual([
      {
        name: "git",
        worktreePath: WORKTREE,
        runs: 3,
        commands: [
          { name: "status", runs: 2 },
          { name: "log", runs: 1 },
        ],
      },
      { name: "git", worktreePath: null, runs: 1, commands: [{ name: "status", runs: 1 }] },
    ]);
  });

  test("keeps the last minute only", () => {
    const { clock, runs, git } = runsAt(1_000_000);
    git("status")(0);
    clock.ms += 30_000;
    git("status")(0);
    expect(runs.counts()).toMatchObject([{ runs: 2 }]);
    clock.ms += 30_000;
    expect(runs.counts()).toMatchObject([{ runs: 1 }]);
    clock.ms += 30_000;
    expect(runs.counts()).toEqual([]);
  });

  test("still has a tool that ran for longer than a minute when it ends", () => {
    const { clock, runs, git } = runsAt();
    const end = git("fetch");
    clock.ms += 90_000;
    expect(runs.counts()).toEqual([]);
    end(5);
    expect(runs.counts()).toMatchObject([{ name: "git", worktreePath: WORKTREE, runs: 0 }]);
  });

  test("hands over the runs that ended between two samples, once", () => {
    const { clock, runs, git } = runsAt();
    git("status")(1);
    // Nothing was sampled yet, so nothing is kept.
    expect(runs.takeEnded()).toEqual([]);
    git("log")(0.5);
    expect(runs.takeEnded()).toMatchObject([{ command: "log", cpuSeconds: 0.5 }]);
    expect(runs.takeEnded()).toEqual([]);
    // The monitor was closed.
    clock.ms += MAX_SAMPLE_GAP_MS + 1;
    git("log")(0.5);
    expect(runs.takeEnded()).toEqual([]);
  });

  test("waits for the end of runs whose processes are gone, and hands them over once", async () => {
    const { runs, git } = runsAt();
    runs.takeEnded();
    const end = git("fetch");
    const running = runs.runningTools();
    expect(running).toMatchObject([{ name: "git", worktreePath: WORKTREE }]);
    const taken = runs.takeOnceEnded(running);
    end(9);
    expect(await taken).toMatchObject([{ command: "fetch", cpuSeconds: 9 }]);
    expect(runs.hasEndedSince(running)).toBe(false);
    expect(runs.takeEnded()).toEqual([]);
    expect(runs.runningTools()).toEqual([]);

    git("status")(1);
    expect(runs.hasEndedSince(running)).toBe(true);
  });

  test("a run that ends does not hide a later one with its process number", () => {
    const { runs, git } = runsAt();
    const end = git("fetch");
    git("status");
    end(0);
    expect(runs.runningTools()).toMatchObject([{ command: "status" }]);
  });
});
