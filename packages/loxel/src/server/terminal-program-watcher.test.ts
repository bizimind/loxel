import { describe, expect, jest, test } from "bun:test";

import { TerminalProgramWatcher, foregroundsOf, parsePs } from "./terminal-program-watcher";

/** A watcher of one terminal, whose foreground is `state.args`. */
function setup() {
  const state: { args: string[] | null; terminals: { id: string; pid: number | null }[] } = {
    args: null,
    terminals: [{ id: "t1", pid: 1 }],
  };
  const onChange = jest.fn();
  const watcher = new TerminalProgramWatcher({
    terminals: () => state.terminals,
    onChange,
    read: () =>
      Promise.resolve(
        new Map([
          [
            1,
            { leader: 2, processes: state.args ? [{ pid: 2, parent: 1, args: state.args }] : [] },
          ],
        ]),
      ),
  });
  return { state, onChange, watcher };
}

describe("TerminalProgramWatcher", () => {
  test("shows a program once two looks in a row find it, and removes it at once", async () => {
    const { state, onChange, watcher } = setup();
    state.args = ["vite"];
    await watcher.look();
    expect(watcher.programOf("t1")).toBeNull();
    await watcher.look();
    expect(watcher.programOf("t1")).toBe("vite");
    await watcher.look();
    expect(onChange).toHaveBeenCalledTimes(1);

    state.args = null;
    await watcher.look();
    expect(watcher.programOf("t1")).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  test("keeps the icon while a short command takes the foreground", async () => {
    const { state, onChange, watcher } = setup();
    for (const args of [["vite"], ["vite"], ["git", "status"], ["vite"]]) {
      state.args = args;
      await watcher.look();
    }
    expect(watcher.programOf("t1")).toBe("vite");
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  test("forgets a terminal that restarts, and tells", async () => {
    const { state, onChange, watcher } = setup();
    state.args = ["vite"];
    await watcher.look();
    await watcher.look();
    state.terminals = [
      { id: "t1", pid: null },
      { id: "t2", pid: 5 },
    ];
    await watcher.look();
    expect(watcher.programOf("t1")).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});

describe("foregroundsOf", () => {
  const at = (pid: number, parent: number, group: number, foregroundGroup: number) => ({
    pid,
    parent,
    group,
    foregroundGroup,
  });

  test("takes the foreground job, not the ones in the background", () => {
    const job = [at(20, 10, 20, 20), at(21, 20, 20, 20)];
    const processes = [at(10, 1, 10, 20), ...job, at(30, 10, 30, 20)];
    expect(foregroundsOf(new Set([10]), processes)).toEqual(
      new Map([[10, { leader: 20, processes: job }]]),
    );
  });

  test("takes only the shell at its prompt, not what draws the prompt", () => {
    const shell = at(10, 1, 10, 10);
    expect(foregroundsOf(new Set([10]), [shell, at(11, 10, 10, 10)])).toEqual(
      new Map([[10, { leader: 10, processes: [shell] }]]),
    );
  });

  test("leaves out a shell without a terminal", () => {
    expect(foregroundsOf(new Set([10]), [at(10, 1, 10, -1)]).size).toBe(0);
  });
});

test("parsePs reads the columns and splits the arguments", () => {
  expect(parsePs("   20    10    20    20 node /a/vite.js --host\n\nnonsense\n")).toEqual([
    { pid: 20, parent: 10, group: 20, foregroundGroup: 20, args: ["node", "/a/vite.js", "--host"] },
  ]);
});
