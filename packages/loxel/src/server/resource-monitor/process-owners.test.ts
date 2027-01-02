import { describe, expect, test } from "bun:test";

import type { ProcessOwner } from "@/api/resource-usage-model";

import { detachedProcesses, processesBelow } from "./process-owners";
import type { ListedProcess } from "./process-reader";

function listed(...rows: [pid: number, parent: number][]): Map<number, ListedProcess> {
  return new Map(
    rows.map(([pid, parent]) => [
      pid,
      {
        pid,
        parent,
        started: 1,
        tty: null,
        discardsChildren: false,
        stopped: false,
        zombie: false,
        name: `p${pid}`,
      },
    ]),
  );
}

const APP: ProcessOwner = { kind: "loxel", part: "app" };
const SERVER: ProcessOwner = { kind: "loxel", part: "server" };
const HOST: ProcessOwner = { kind: "loxel", part: "terminalHost" };
const TERMINAL: ProcessOwner = { kind: "terminal", terminalId: "t" };

describe("processesBelow", () => {
  test("gives each process to the closest root above it", () => {
    const processes = listed([10, 1], [11, 10], [12, 11], [20, 1], [21, 20], [22, 21], [30, 1]);
    const roots = new Map<number, ProcessOwner>([
      [10, APP],
      [11, SERVER],
      [20, HOST],
      [21, TERMINAL],
    ]);
    const owned = [...processesBelow(processes, roots).values()];
    expect(owned.map(({ pid, owner, ownerParent }) => [pid, owner, ownerParent])).toEqual([
      [10, APP, null],
      [11, SERVER, null],
      [12, SERVER, 11],
      [20, HOST, null],
      [21, TERMINAL, null],
      [22, TERMINAL, 21],
    ]);
  });

  test("ends at a loop in the list", () => {
    expect(processesBelow(listed([1, 2], [2, 1]), new Map([[9, APP]])).size).toBe(0);
  });
});

test("detachedProcesses keeps marked processes and all below them, as trees", () => {
  const marker = { terminalId: "t", worktreePath: "/w" };
  const detached = detachedProcesses(
    listed([40, 1], [41, 40], [42, 41], [50, 1]),
    new Map([
      [40, marker],
      [42, marker],
    ]),
  );
  expect(detached.map(({ pid, owner, ownerParent }) => [pid, owner.kind, ownerParent])).toEqual([
    [40, "detached", null],
    [41, "detached", 40],
    [42, "detached", 41],
  ]);
});
