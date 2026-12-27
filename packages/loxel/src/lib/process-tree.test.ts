import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";

import { freezeTrees, parseProcesses, resumeTrees, signalIfAlive } from "./process-tree";

/** Nothing in this file sends a signal. */
let kill: Mock<typeof process.kill>;

beforeEach(() => {
  kill = spyOn(process, "kill").mockReturnValue(true);
});

afterEach(() => kill.mockRestore());

const row = (pid: number, parent: number, state = "S") =>
  `${pid} ${parent} ${pid} ${state} Fri Dec 25 05:01:02 2026`;

test("sends nothing for the system's first process, or for a group of processes", () => {
  const processes = parseProcesses([row(1, 0), row(20, 1)].join("\n"));
  for (const pid of [1, 0, -1, -20]) {
    signalIfAlive(pid, "SIGTERM");
    expect(() => freezeTrees([pid])).toThrow();
    expect(() => resumeTrees([20, pid], [], processes)).toThrow();
  }
  expect(kill).not.toHaveBeenCalled();
});

test("resumes children before their parents, without suspended jobs", () => {
  const processes = parseProcesses(
    [row(20, 1, "Ts"), row(21, 20, "T+"), row(22, 21, "T+"), row(23, 20, "T"), row(30, 1)].join(
      "\n",
    ),
  );
  const started = processes.get(23)?.started ?? 0;
  resumeTrees([20], [{ pid: 23, started }], processes);
  expect(kill.mock.calls).toEqual([
    [22, "SIGCONT"],
    [21, "SIGCONT"],
    [20, "SIGCONT"],
  ]);
});

test("reads which processes are stopped, on macOS and Linux", () => {
  const states = ["Ss+", "TNs", "T+", "Z", "t"];
  const processes = parseProcesses(states.map((state, i) => row(i + 10, 1, state)).join("\n"));
  const stopped = [...processes.values()].map((process) => process.stopped);
  expect(stopped).toEqual([false, true, true, false, false]);
});
