import { describe, expect, test } from "bun:test";

import {
  limitCommand,
  parseCpuTime,
  parseLinuxCpuSeconds,
  parseLinuxDisk,
  parseLinuxMemory,
  parseProcessList,
  parseTerminalMarker,
} from "./process-reader";

const TERMINAL_ID = "0b0f7a52-6f0e-4a5f-9f51-1f2f7d1a9c11";

describe("parseProcessList", () => {
  test("reads macOS rows: a path with spaces, a login shell, no terminal, and no zombies", () => {
    const stdout = `
  501     1 S    ??       2048 Fri Dec  4 15:10:15 2026     /Applications/Loxel.app/Contents/Loxel Helper (Renderer)
  502   501 Ss   ttys012   100 Fri Dec 25 05:01:02 2026     -zsh
  503   502 Z    ttys012     0 Fri Dec 25 05:01:02 2026     (git)
`;
    expect(parseProcessList(stdout)).toEqual([
      {
        pid: 501,
        parent: 1,
        started: Date.UTC(2026, 11, 4, 15, 10, 15) / 1000,
        tty: null,
        residentBytes: 2048 * 1024,
        stopped: false,
        name: "Loxel Helper (Renderer)",
      },
      expect.objectContaining({ pid: 502, tty: "ttys012", name: "zsh" }),
    ]);
  });

  test("reads Linux rows", () => {
    const stdout =
      "   77     1 Ssl  ?         900 Fri Dec 25 05:01:02 2026 node\n   78    77 S+   pts/3     900 Fri Dec 25 05:01:02 2026 bash";
    expect(parseProcessList(stdout).map(({ name, tty }) => [name, tty])).toEqual([
      ["node", null],
      ["bash", "pts/3"],
    ]);
  });

  test("tells a stopped process, but not one a debugger holds", () => {
    const row = (state: string) => `78 77 ${state} pts/3 900 Fri Dec 25 05:01:02 2026 bash`;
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

test("parseLinuxCpuSeconds skips a name with spaces and parentheses", () => {
  const stat = "77 (a) b (c)) S 1 77 77 0 -1 4194560 1 0 0 0 250 50 9 9 20 0 1 0 100";
  expect(parseLinuxCpuSeconds(stat)).toBe(3);
});

test("parseLinuxMemory adds what is swapped out", () => {
  const status = "Name:\tnode\nVmRSS:\t  900 kB\nRssAnon:\t  500 kB\nVmSwap:\t  100 kB\n";
  expect(parseLinuxMemory(status)).toBe(600 * 1024);
  expect(parseLinuxMemory("Name:\tkthread\n")).toBeNull();
});

test("parseLinuxDisk reads what reached the disk, and nothing from a file it may not read", () => {
  const io =
    "rchar: 900\nwchar: 800\nsyscr: 7\nsyscw: 6\nread_bytes: 4096\nwrite_bytes: 8192\ncancelled_write_bytes: 1\n";
  expect(parseLinuxDisk(io)).toEqual({ read: 4096, written: 8192 });
  expect(parseLinuxDisk("")).toBeNull();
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
