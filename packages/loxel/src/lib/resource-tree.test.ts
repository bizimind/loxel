import { describe, expect, test } from "bun:test";

import type {
  ProcessOwner,
  ProcessUsage,
  ResourceUsage,
  ToolUsage,
} from "@/api/resource-usage-model";

import {
  DEFAULT_HIDDEN_GROUPS,
  type MonitorTab,
  type ResourceGroup,
  type ResourceNames,
  type ResourceNode,
  type Usage,
  buildResourceTree,
  compareNodes,
  filterTree,
  flattenProcesses,
  totalUsage,
} from "./resource-tree";

const WORKTREE = "/repo/.worktrees/task";
const TERMINAL: ProcessOwner = { kind: "terminal", terminalId: "t1" };
const TS_SERVER: ProcessOwner = { kind: "languageServer", name: "ts-lsp", worktreePath: WORKTREE };

const names: ResourceNames = {
  worktree: (path) =>
    path.startsWith("/repo/")
      ? {
          projectId: "repo",
          project: "repo",
          label: "Task",
          projectAvatar: { kind: "project", id: "p1", name: "repo" },
          avatar: { kind: "worktree", name: "task" },
        }
      : null,
  languageServer: (name) =>
    name === "ts-lsp" ? { name: "TypeScript", languageIds: ["typescript"] } : undefined,
};

function proc(
  pid: number,
  parent: number | null,
  name: string,
  owner: ProcessOwner = TERMINAL,
  use: Partial<Usage> = {},
): ProcessUsage {
  const { cpu = 1, memory = 10, disk = null } = use;
  return {
    pid,
    started: 1,
    parent,
    name,
    command: name,
    owner,
    cpuPercent: cpu,
    memoryBytes: memory,
    disk,
  };
}

function usageOf(processes: ProcessUsage[], tools: ToolUsage[] = []): ResourceUsage {
  return {
    machine: { cpuPercent: 1, cores: 8, memoryUsedBytes: 1, memoryTotalBytes: 2, swapUsedBytes: 0 },
    processes,
    terminals: [
      {
        id: "t1",
        worktreePath: WORKTREE,
        windowId: "w",
        isShown: true,
        lastActiveAt: 5,
        isFrozen: false,
      },
    ],
    tools,
  };
}

const terminalTab: MonitorTab = {
  worktreePath: WORKTREE,
  windowId: "w",
  id: "terminal-t1",
  title: "claude",
  group: "terminals",
  terminalId: "t1",
};
const fileTab: MonitorTab = {
  worktreePath: WORKTREE,
  windowId: "w",
  id: "file-a",
  title: "a.ts",
  group: "editors",
  language: "typescript",
};

function build(
  processes: ProcessUsage[],
  tabs: MonitorTab[] = [],
  hidden: readonly ResourceGroup[] = DEFAULT_HIDDEN_GROUPS,
) {
  return buildResourceTree(usageOf(processes), { names, tabs, hidden: new Set(hidden) });
}

function find(nodes: readonly ResourceNode[], id: string): ResourceNode {
  const queue = [...nodes];
  for (let node = queue.pop(); node; node = queue.pop()) {
    if (node.id === id) return node;
    queue.push(...node.children);
  }
  throw new Error(`No row ${id}`);
}

describe("buildResourceTree", () => {
  test("puts a terminal under its project and worktree, as its shell's row", () => {
    const tree = build(
      [proc(1, null, "zsh"), proc(2, 1, "claude", TERMINAL, { cpu: 5 })],
      [terminalTab],
    );
    const [project] = tree;
    expect(project).toMatchObject({ kind: "project", label: "repo", own: null });
    const [worktree] = project!.children;
    expect(worktree).toMatchObject({ kind: "worktree", label: "Task", own: null });
    expect(worktree!.children).toEqual([
      expect.objectContaining({
        kind: "terminal",
        label: "claude",
        own: { cpu: 1, memory: 10, disk: null },
        total: { cpu: 6, memory: 20, disk: null },
        lastActiveAt: 5,
        tab: terminalTab,
      }),
    ]);
    expect(project!.total).toEqual({ cpu: 6, memory: 20, disk: null });
  });

  test("keeps processes whose parent exited while they were listed", () => {
    // Listed before the shell, as after process numbers start over.
    const orphan = proc(3, 2, "node", TERMINAL, { memory: 100 });
    const terminal = find(build([orphan, proc(5, null, "zsh")]), "terminal:t1");
    expect(terminal).toMatchObject({ detail: "zsh", own: { memory: 10 }, total: { memory: 110 } });
  });

  test("counts a language server once, linked to the tabs it works for", () => {
    const tree = build([proc(1, null, "tsc", TS_SERVER, { memory: 100 })], [terminalTab, fileTab]);
    const server = find(tree, "process:1");
    expect(server).toMatchObject({
      kind: "languageServer",
      label: "TypeScript",
      usedBy: [fileTab],
      languageServer: { name: "ts-lsp", worktreePath: WORKTREE },
    });
    // Restarted, not ended.
    expect(server.processes).toBeUndefined();
    expect(find(tree, `worktree:${WORKTREE}`).total.memory).toBe(100);
  });

  describe("tools", () => {
    const tool = (use: Partial<ToolUsage> = {}): ToolUsage => ({
      name: "git",
      worktreePath: WORKTREE,
      runs: 3,
      commands: [],
      cpuPercent: 5,
      ...use,
    });
    const options = { names, tabs: [], hidden: new Set(DEFAULT_HIDDEN_GROUPS) };
    const inWorktree = (usage: ResourceUsage) =>
      find(buildResourceTree(usage, options), `worktree:${WORKTREE}`);
    const owner: ProcessOwner = { kind: "tool", name: "git", worktreePath: WORKTREE };

    test("have one row in their worktree, for the runs that ended and those that did not", () => {
      const running = [proc(7, null, "git", owner), proc(8, 7, "ssh", owner)];
      const usage = usageOf(running, [tool()]);
      const worktree = inWorktree(usage);
      const row = worktree.children.find(({ kind }) => kind === "tool");
      expect(row).toMatchObject({
        label: "git",
        detail: "3 runs in the last minute",
        own: { cpu: 6, memory: 10 },
        total: { cpu: 7, memory: 20 },
        size: 2,
      });
      expect(worktree.total.cpu).toBe(7);
      expect(totalUsage(usage).cpu).toBe(7);
      // Loxel runs it, so the user cannot end it.
      expect(row!.children[0]!.processes).toBeUndefined();
      // The flat list has the tool as one row too, with the processes below it on their own.
      const flat = flattenProcesses([worktree]).map(({ node }) => node.label);
      expect(flat.filter((label) => label !== "Terminal")).toEqual(["git", "ssh"]);
    });

    test("have a row while they run, however long ago they started", () => {
      const row = inWorktree(usageOf([proc(7, null, "git", owner)])).children.find(
        ({ kind }) => kind === "tool",
      );
      expect(row).toMatchObject({ label: "git", total: { memory: 10 } });
      expect(row!.detail).toBeUndefined();
    });

    test("share a row under Loxel itself for worktrees with nothing else listed", () => {
      const status = (count: number) => [{ name: "status", runs: count }];
      const usage = usageOf(
        [],
        [
          tool(),
          tool({ worktreePath: "/repo/a", runs: 2, commands: status(2) }),
          tool({ worktreePath: "/repo/b", runs: 1, commands: status(1) }),
          tool({ worktreePath: null, runs: 1, commands: [{ name: "log", runs: 1 }] }),
        ],
      );
      const tree = buildResourceTree(usage, options);
      expect(() => find(tree, "worktree:/repo/a")).toThrow();
      expect(find(tree, `worktree:${WORKTREE}`).total.cpu).toBe(5);
      expect(find(tree, "loxel").children).toMatchObject([
        {
          label: "git",
          detail: "4 runs in the last minute · 2 worktrees",
          hint: "Includes 2 worktrees with nothing else listed\nstatus: 3\nlog: 1",
          total: { cpu: 15 },
        },
      ]);

      // The same once the user hides what else the worktree has.
      const hidden = new Set<ResourceGroup>(["terminals"]);
      const [loxel, ...others] = buildResourceTree(usage, { ...options, hidden });
      expect(others).toEqual([]);
      expect(loxel!.children).toMatchObject([
        { detail: "7 runs in the last minute · 3 worktrees" },
      ]);
    });

    test("are under Loxel itself without a worktree, and hidden with their group", () => {
      const usage = usageOf([], [tool({ worktreePath: null, runs: 1 })]);
      const loxel = find(buildResourceTree(usage, options), "loxel");
      expect(loxel.children).toMatchObject([{ label: "git", detail: "1 run in the last minute" }]);
      const hidden = new Set<ResourceGroup>(["tools"]);
      expect(find(buildResourceTree(usage, { ...options, hidden }), "loxel").children).toEqual([]);
    });
  });

  test("lists tabs without a process only when asked, linked to the servers they use", () => {
    const processes = [proc(1, null, "tsc", TS_SERVER)];
    const id = `tab:w:${WORKTREE}:file-a`;
    expect(() => find(build(processes, [fileTab]), id)).toThrow();
    expect(find(build(processes, [fileTab], []), id)).toMatchObject({
      kind: "tab",
      own: null,
      total: { cpu: null, memory: 0 },
      uses: [{ id: "process:1", label: "TypeScript", name: "ts-lsp" }],
    });
  });

  test("leaves out hidden groups, and worktrees with nothing else", () => {
    const processes = [
      proc(1, null, "zsh"),
      proc(2, 1, "claude"),
      proc(3, null, "tsc", TS_SERVER),
      proc(4, null, "Loxel", { kind: "loxel", part: "app" }),
    ];
    const tree = build(processes, [fileTab], ["languageServers", "editors", "loxel"]);
    const worktree = find(tree, `worktree:${WORKTREE}`);
    expect(worktree.children.map(({ kind }) => kind)).toEqual(["terminal"]);
    // What runs in a terminal is still listed.
    expect(find(tree, "process:2").label).toBe("claude");
    expect(worktree.total.memory).toBe(20);
    expect(build(processes, [], ["terminals", "languageServers", "loxel"])).toEqual([]);
    // The total is of everything, hidden or not.
    expect(totalUsage(usageOf(processes)).memory).toBe(40);
  });

  test("shows many processes of one name side by side as one row", () => {
    const workers = [2, 3, 4, 5].map((pid) => proc(pid, 1, "bun", TERMINAL, { cpu: pid }));
    const group = find(build([proc(1, null, "zsh"), ...workers, proc(6, 2, "git")]), "group:1:bun");
    expect(group).toMatchObject({
      count: 4,
      own: { cpu: 14, memory: 40 },
      total: { cpu: 15, memory: 50 },
    });
    expect(group.processes).toHaveLength(4);
  });

  test("shows a command that keeps starting itself as one row, ended from its first", () => {
    const chain = Array.from({ length: 600 }, (_, i) => proc(i + 2, i + 1, "git"));
    const tree = build([proc(1, null, "zsh"), ...chain]);
    const group = find(tree, "group:process:2");
    expect(group).toMatchObject({
      count: 600,
      total: { cpu: 600, memory: 6000 },
      detail: "first 50 listed",
      size: 600,
      processes: [{ pid: 2, started: 1 }],
    });
    expect(flattenProcesses([group])).toHaveLength(1);
    expect(find(tree, "terminal:t1").total).toEqual({ cpu: 601, memory: 6010, disk: null });
  });

  test("keeps what left its terminal apart, with where it was started", () => {
    const owner: ProcessOwner = { kind: "detached", terminalId: "t1", worktreePath: WORKTREE };
    const tree = build([proc(9, null, "node", owner)], [terminalTab]);
    const detached = find(tree, "detached");
    expect(detached.children).toEqual([
      expect.objectContaining({
        label: "node",
        detail: "from Task",
        tab: terminalTab,
        processes: [{ pid: 9, started: 1 }],
      }),
    ]);
  });

  test("shows Loxel's own processes, which cannot be ended", () => {
    const part = (name: "app" | "server" | "terminalHost"): ProcessOwner => ({
      kind: "loxel",
      part: name,
    });
    const tree = build([
      proc(1, null, "Loxel", part("app")),
      proc(2, null, "loxel-server", part("server")),
      proc(3, 2, "git", part("server")),
      proc(4, null, "loxel-terminal-host", part("terminalHost")),
      proc(5, null, "loxel-terminal-host", part("terminalHost")),
    ]);
    const loxel = find(tree, "loxel");
    expect(loxel.children.map(({ label, count, total }) => [label, count, total.cpu])).toEqual([
      ["App", undefined, 1],
      ["Server", undefined, 2],
      ["Terminal hosts", 2, 2],
    ]);
    const rows = flattenProcesses([loxel]).map(({ node }) => node);
    expect(rows.some(({ processes }) => processes)).toBe(false);
  });

  test("adds up reads and writes apart, with processes that have no disk numbers", () => {
    const disk = { read: 1, written: 20 };
    const tree = build([
      proc(1, null, "zsh"),
      proc(2, 1, "tar", TERMINAL, { disk }),
      proc(3, 1, "git", TERMINAL, { disk }),
    ]);
    expect(find(tree, "terminal:t1")).toMatchObject({
      own: { disk: null },
      total: { disk: { read: 2, written: 40 } },
    });
  });

  test("says that CPU is not measured yet, rather than none", () => {
    const [project] = build([proc(1, null, "zsh", TERMINAL, { cpu: null })]);
    expect(project!.total.cpu).toBeNull();
  });
});

describe("flattenProcesses", () => {
  test("lists each process once, with where it is and its tab", () => {
    const tree = build(
      [proc(1, null, "zsh"), proc(2, 1, "claude"), proc(3, 2, "git")],
      [terminalTab],
    );
    expect(
      flattenProcesses(tree).map(({ node, place }) => [node.label, place, node.tab?.id]),
    ).toEqual([
      ["claude", "Task", "terminal-t1"],
      ["claude", "Task › claude", "terminal-t1"],
      ["git", "Task › claude", "terminal-t1"],
    ]);
  });
});

describe("filterTree", () => {
  const tree = build([proc(1, null, "zsh"), proc(2, 1, "claude"), proc(3, 2, "git")]);

  test("keeps matches with what is above and below them, and their numbers", () => {
    const filtered = filterTree(tree, "claude");
    expect(filtered.map(({ label }) => label)).toEqual(["repo"]);
    expect(find(filtered, "process:3").label).toBe("git");
    expect(find(filtered, "terminal:t1").total).toEqual(find(tree, "terminal:t1").total);
  });

  test("keeps nothing when nothing matches", () => {
    expect(filterTree(tree, "cargo")).toEqual([]);
  });
});

describe("compareNodes", () => {
  test("sorts by the column, with rows that have no value and Loxel itself last", () => {
    const tree = build(
      [
        proc(1, null, "zsh", TERMINAL, { cpu: 1 }),
        proc(2, null, "tsc", TS_SERVER, { cpu: 50 }),
        proc(3, null, "Loxel", { kind: "loxel", part: "app" }, { cpu: 99 }),
      ],
      [fileTab],
      [],
    );
    const byCpu = (nodes: readonly ResourceNode[]) =>
      nodes
        .toSorted((a, b) => compareNodes(a, b, { column: "cpu", descending: true }))
        .map(({ label }) => label);
    expect(byCpu(find(tree, `worktree:${WORKTREE}`).children)).toEqual([
      "TypeScript",
      "Terminal",
      "a.ts",
    ]);
    expect(byCpu(tree)).toEqual(["repo", "Loxel itself"]);
  });

  test("sorts by reads and writes together, own or total", () => {
    const tree = build([
      proc(1, null, "zsh"),
      proc(2, 1, "make", TERMINAL, { disk: { read: 0, written: 5 } }),
      proc(3, 2, "cc", TERMINAL, { disk: { read: 9, written: 0 } }),
      proc(4, 1, "tar", TERMINAL, { disk: { read: 4, written: 4 } }),
    ]);
    const order = (own: boolean) =>
      find(tree, "terminal:t1")
        .children.toSorted((a, b) => compareNodes(a, b, { column: "disk", own, descending: true }))
        .map(({ label }) => label);
    expect(order(false)).toEqual(["make", "tar"]);
    expect(order(true)).toEqual(["tar", "make"]);
  });

  test("sorts rows that are no process by their total, also for own use", () => {
    const row = (label: string, cpu: number): ResourceNode => ({
      id: label,
      kind: "worktree",
      label,
      own: null,
      total: { cpu, memory: 100 - cpu, disk: null },
      size: 1,
      children: [],
    });
    const sorted = [row("light", 1), row("heavy", 9)].toSorted((a, b) =>
      compareNodes(a, b, { column: "cpu", own: true, descending: true }),
    );
    expect(sorted.map(({ label }) => label)).toEqual(["heavy", "light"]);
  });
});
