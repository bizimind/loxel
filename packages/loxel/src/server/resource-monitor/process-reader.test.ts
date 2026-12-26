import { describe, expect, test } from "bun:test";

import {
  linuxFileName,
  limitCommand,
  parseCpuTime,
  parseLinuxMemory,
  parseProcessList,
  parseTerminalMarker,
} from "./process-reader";

const TERMINAL_ID = "0b0f7a52-6f0e-4a5f-9f51-1f2f7d1a9c11";

test("reads the name of a program from Linux's link, also after an update replaced it", () => {
  expect(linuxFileName("/usr/lib/my app/node")).toBe("node");
  expect(linuxFileName("/usr/bin/node (deleted)")).toBe("node");
});

describe("parseProcessList", () => {
  test("reads macOS rows: a path with spaces, a login shell, no terminal, and a zombie", () => {
    const stdout = `
  501     1 S    ??       2048 4004 Fri Dec  4 15:10:15 2026     /Applications/Loxel.app/Contents/Loxel Helper (Renderer)
  502   501 Ss   ttys012   100 4004 Fri Dec 25 05:01:02 2026     -zsh
  503   502 Z    ttys012     0 4004 Fri Dec 25 05:01:02 2026     (git)
`;
    expect(parseProcessList(stdout)).toEqual([
      {
        pid: 501,
        parent: 1,
        started: Date.UTC(2026, 11, 4, 15, 10, 15) / 1000,
        tty: null,
        residentBytes: 2048 * 1024,
        stopped: false,
        zombie: false,
        discardsChildren: false,
        name: "Loxel Helper (Renderer)",
      },
      expect.objectContaining({ pid: 502, tty: "ttys012", name: "zsh" }),
      expect.objectContaining({ pid: 503, parent: 502, zombie: true }),
    ]);
  });

  test("tells a process that ignores the end of its children", () => {
    const row = (flags: string) => `78 77 S ?? 900 ${flags} Fri Dec 25 05:01:02 2026 perl`;
    const processes = ["4004", "40004004"].map((flags) => parseProcessList(row(flags))[0]);
    expect(processes.map((process) => process?.discardsChildren)).toEqual([false, true]);
  });

  test("reads Linux rows", () => {
    const stdout =
      "   77     1 Ssl  ?         900 4004 Fri Dec 25 05:01:02 2026 node\n   78    77 S+   pts/3     900 4004 Fri Dec 25 05:01:02 2026 bash";
    expect(parseProcessList(stdout).map(({ name, tty }) => [name, tty])).toEqual([
      ["node", null],
      ["bash", "pts/3"],
    ]);
  });

  test("lists a process that emptied its name", () => {
    const [process] = parseProcessList(
      "  78    77 S+   pts/3     900 4004 Fri Dec 25 05:01:02 2026 ",
    );
    expect(process).toMatchObject({ pid: 78, name: "(no name)" });
  });

  test("does not take a process whose first thread has ended for a zombie", () => {
    const rows = ["Z", "Z+", "Zl", "Zsl+"].map(
      (state) => `78 77 ${state} pts/3 900 4004 Fri Dec 25 05:01:02 2026 node <defunct>`,
    );
    const zombies = rows.map((row) => parseProcessList(row)[0]?.zombie);
    expect(zombies).toEqual([true, true, false, false]);
  });

  test("tells a stopped process, but not one a debugger holds", () => {
    const row = (state: string) => `78 77 ${state} pts/3 900 4004 Fri Dec 25 05:01:02 2026 bash`;
    const stopped = ["Ss", "Ts", "T+", "TN+", "t"].map((state) => parseProcessList(row(state)));
    expect(stopped.map(([process]) => process?.stopped)).toEqual([false, true, true, true, false]);
  });
});

test("limitCommand keeps long agent commands whole, and marks what it cuts", () => {
  const agent = `claude -p ${"x".repeat(2000)}`;
  expect(limitCommand(agent)).toBe(agent);
  expect(limitCommand("x".repeat(20_000))).toEndWith("x…");
});

test("parseCpuTime reads minutes past an hour, hours and days", () => {
  expect(["0:01.50", "35184:30.83", "01:02:03", "2-01:00:00"].map(parseCpuTime)).toEqual([
    1.5,
    35184 * 60 + 30.83,
    3723,
    176_400,
  ]);
});

test("parseLinuxMemory adds what is swapped out", () => {
  const status = "Name:\tnode\nVmRSS:\t  900 kB\nRssAnon:\t  500 kB\nVmSwap:\t  100 kB\n";
  expect(parseLinuxMemory(status)).toBe(600 * 1024);
  expect(parseLinuxMemory("Name:\tnode\nVmRSS:\t  900 kB\n")).toBe(900 * 1024);
  expect(parseLinuxMemory("Name:\tkthread\n")).toBe(0);
});

describe("parseTerminalMarker", () => {
  const SOCKET = "/state/loxel/run/cli.sock";
  const environment = `node a.js SHELL=/bin/zsh LOXEL_SOCKET=${SOCKET} LOXEL_WORKTREE=/Users/me/my repo/task LOXEL_TERMINAL_ID=${TERMINAL_ID} HOME=/Users/me`;

  test("finds the terminal, and a worktree path with spaces", () => {
    expect(parseTerminalMarker(environment, SOCKET)).toEqual({
      terminalId: TERMINAL_ID,
      worktreePath: "/Users/me/my repo/task",
    });
  });

  test("reads a worktree path at the end, where Linux adds a separator", () => {
    const last = `LOXEL_SOCKET=${SOCKET} LOXEL_TERMINAL_ID=${TERMINAL_ID} LOXEL_WORKTREE=/a/my repo `;
    expect(parseTerminalMarker(last, SOCKET)?.worktreePath).toBe("/a/my repo");
  });

  test("leaves the terminals of another Loxel alone", () => {
    expect(parseTerminalMarker(environment, "/state/loxel-dev/run/cli.sock")).toBeNull();
    expect(parseTerminalMarker(environment.replace("LOXEL_SOCKET", "X"), SOCKET)).toBeNull();
  });

  test("ignores environments without a terminal", () => {
    expect(parseTerminalMarker(`node a.js LOXEL_SOCKET=${SOCKET} HOME=/a`, SOCKET)).toBeNull();
  });
});
