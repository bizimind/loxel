import { describe, expect, test } from "bun:test";

import type {
  ProcessOwner,
  ProcessUsage,
  ResourceUsage,
  ToolUsage,
} from "@/api/resource-usage-model";
import type { BrowserPageProcesses } from "@/electron/browser-page-protocol";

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
  worktrees: [],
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
  finishedCpuPercent: number | null = 0,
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
    finishedCpuPercent,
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
  pages: BrowserPageProcesses[] = [],
) {
  return buildResourceTree(usageOf(processes), { names, tabs, pages, hidden: new Set(hidden) });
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
        own: { cpu: 1, finishedCpu: 0, memory: 10, disk: null },
        total: { cpu: 6, finishedCpu: 0, memory: 20, disk: null },
        lastActiveAt: 5,
        tab: terminalTab,
      }),
    ]);
    expect(project!.total).toEqual({ cpu: 6, finishedCpu: 0, memory: 20, disk: null });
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
    const options = { names, tabs: [], pages: [], hidden: new Set(DEFAULT_HIDDEN_GROUPS) };
    const inWorktree = (usage: ResourceUsage) =>
      find(buildResourceTree(usage, options), `worktree:${WORKTREE}`);
    const owner: ProcessOwner = { kind: "tool", name: "git", worktreePath: WORKTREE };
    const toolRow = (worktree: ResourceNode) =>
      find([worktree], `internals:${WORKTREE}`).children.find(({ kind }) => kind === "tool");

    test("have one row in their worktree, for the runs that ended and those that did not", () => {
      const running = [proc(7, null, "git", owner), proc(8, 7, "ssh", owner)];
      const usage = usageOf(running, [tool()]);
      const worktree = inWorktree(usage);
      const row = toolRow(worktree);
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
      const row = toolRow(inWorktree(usageOf([proc(7, null, "git", owner)])));
      expect(row).toMatchObject({ label: "git", total: { memory: 10 } });
      expect(row!.detail).toBeUndefined();
    });

    test("share a row under Loxel itself for worktrees with nothing else running", () => {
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
          hint: "Includes 2 worktrees with nothing else running\nstatus: 3\nlog: 1",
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
      uses: [{ id: "process:1", label: "TypeScript", languageServer: "ts-lsp" }],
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
    expect(find(tree, "terminal:t1").total).toMatchObject({ cpu: 601, memory: 6010 });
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

  test("counts finished commands in the total of what started them, not in its own use", () => {
    const processes = [
      proc(1, null, "zsh", TERMINAL, { cpu: 1 }, 5),
      proc(2, 1, "claude", TERMINAL, { cpu: 2 }, 80),
      // Not known.
      proc(3, 1, "sudo", TERMINAL, { cpu: 4 }, null),
    ];
    const tree = build(processes);
    expect(find(tree, "process:2")).toMatchObject({
      own: { cpu: 2, finishedCpu: 0 },
      total: { cpu: 82, finishedCpu: 80 },
    });
    expect(find(tree, "terminal:t1")).toMatchObject({
      own: { cpu: 1, finishedCpu: 0 },
      total: { cpu: 92, finishedCpu: 85 },
    });
    expect(totalUsage(usageOf(processes)).cpu).toBe(92);
  });

  test("says that CPU is not measured yet, rather than none", () => {
    const [project] = build([proc(1, null, "zsh", TERMINAL, { cpu: null }, null)]);
    expect(project!.total.cpu).toBeNull();
  });
});

describe("browser pages", () => {
  const APP: ProcessOwner = { kind: "loxel", part: "app" };
  const OTHER = "/repo/.worktrees/other";
  const page = (
    id: number,
    pids: number[],
    {
      worktreePath = WORKTREE,
      incognito = false,
    }: { worktreePath?: string; incognito?: boolean } = {},
  ): BrowserPageProcesses => ({
    webContentsId: id,
    worktreePath,
    pids,
    isFrozen: false,
    tab: incognito
      ? null
      : { windowId: "w", id: `browser-${id}`, title: `Page ${id}`, url: `https://${id}.test/` },
  });
  const app = [
    proc(1, null, "Loxel", APP),
    proc(2, 1, "Loxel Helper", APP),
    proc(3, 1, "Loxel Helper", APP, { cpu: 5 }),
    proc(4, 1, "Loxel Helper", APP, { cpu: 7 }),
  ];
  const buildPages = (pages: BrowserPageProcesses[], hidden?: ResourceGroup[]) =>
    build(app, [], hidden, pages);
  /** The CPU of all rows at the top, where each process of `app` counts once. */
  const sum = (tree: ResourceNode[]) =>
    tree.reduce((total, node) => total + (node.total.cpu ?? 0), 0);

  test("moves a page's processes from Loxel itself to a row in its worktree", () => {
    const tree = buildPages([page(10, [3, 4])]);
    expect(find(tree, `worktree:${WORKTREE}`).children.map(({ id }) => id)).toContain("page:10");
    expect(find(tree, "page:10")).toMatchObject({
      label: "Page 10",
      own: { cpu: 5 },
      total: { cpu: 12, memory: 20 },
      tab: { id: "browser-10", worktreePath: WORKTREE, group: "browserPages" },
      children: [{ id: "process:4", label: "Embedded page" }],
    });
    expect(find(tree, "loxel").total.cpu).toBe(2);
    expect(sum(tree)).toBe(14);
  });

  test("gives a process that pages share a row of its own, linked to them", () => {
    const tree = buildPages([page(10, [3]), page(11, [4, 3])]);
    const shared = find(tree, "process:3");
    expect(shared).toMatchObject({ label: "Shared by 2 pages", total: { cpu: 5 } });
    expect(shared.usedBy?.map(({ title }) => title)).toEqual(["Page 10", "Page 11"]);
    expect(shared.processes).toBeUndefined();
    const uses = [{ id: "process:3", label: "Shared by 2 pages" }];
    expect(find(tree, "page:10")).toMatchObject({ own: null, total: { cpu: null }, size: 0, uses });
    expect(find(tree, "page:11")).toMatchObject({ own: { cpu: 7 }, total: { cpu: 7 }, uses });
    expect(find(tree, `worktree:${WORKTREE}`).children).toContain(shared);
    expect(sum(tree)).toBe(14);
    expect(flattenProcesses(tree).filter(({ node }) => node.id === "process:3")).toHaveLength(1);
  });

  test("keeps a process shared across worktrees apart from them", () => {
    const tree = buildPages([page(10, [3]), page(11, [3], { worktreePath: OTHER })]);
    expect(find(tree, "shared-pages").children.map(({ id }) => id)).toEqual(["process:3"]);
    expect(find(tree, `worktree:${OTHER}`).total.cpu).toBeNull();
    expect(sum(tree)).toBe(14);
  });

  test("counts an incognito page without a title or a tab", () => {
    const node = find(buildPages([page(10, [3], { incognito: true })]), "page:10");
    expect(node).toMatchObject({ label: "Incognito", total: { cpu: 5 } });
    expect(node.tab).toBeUndefined();
  });

  test("leaves out pages whose processes are not in the sample, and never takes others'", () => {
    const processes = [...app, proc(5, null, "zsh")];
    const tree = build(processes, [], undefined, [page(10, [999_999_999]), page(11, [5])]);
    expect(find(tree, `worktree:${WORKTREE}`).children.map(({ kind }) => kind)).toEqual([
      "terminal",
    ]);
    expect(find(tree, "loxel").total.cpu).toBe(14);
  });

  test("hides pages with their numbers", () => {
    const tree = buildPages([page(10, [3]), page(11, [4]), page(12, [4])], ["browserPages"]);
    expect(find(tree, `worktree:${WORKTREE}`).children.map(({ kind }) => kind)).toEqual([
      "terminal",
    ]);
    expect(find(tree, "loxel").total.cpu).toBe(2);
  });
});

test("lists worktrees without tabs, unless they are hidden, and gives them no tool rows", () => {
  const EMPTY = "/repo/.worktrees/empty";
  const git = { name: "git", runs: 1, commands: [], cpuPercent: 1 };
  const usage = usageOf(
    [proc(1, null, "zsh")],
    [
      { ...git, worktreePath: WORKTREE },
      { ...git, worktreePath: EMPTY },
    ],
  );
  const options = { names: { ...names, worktrees: [WORKTREE, EMPTY] }, tabs: [], pages: [] };
  const [project, loxel] = buildResourceTree(usage, { ...options, hidden: new Set() });
  expect(project?.children.map(({ id }) => id)).toEqual([
    `worktree:${WORKTREE}`,
    `worktree:${EMPTY}`,
  ]);
  expect(project?.children[1]?.children).toEqual([]);
  expect(loxel?.children.map(({ label }) => label)).toEqual(["git"]);
  const [listed] = buildResourceTree(usage, { ...options, hidden: new Set(["emptyWorktrees"]) });
  expect(listed?.children).toHaveLength(1);
});

test("what Loxel runs for a worktree is in one row, and marked as internal like Loxel itself", () => {
  const tree = build([
    proc(1, null, "zsh"),
    proc(2, null, "tsc", TS_SERVER),
    proc(3, null, "Loxel", { kind: "loxel", part: "app" }),
  ]);
  const internals = find(tree, `internals:${WORKTREE}`);
  expect(internals.children.map(({ label }) => label)).toEqual(["TypeScript"]);
  const marked = (id: string) => Boolean(find(tree, id).isInternal);
  expect([internals.id, "process:2", "loxel", "loxel:app"].map(marked)).toEqual(
    Array(4).fill(true),
  );
  expect([`worktree:${WORKTREE}`, "terminal:t1"].map(marked)).toEqual([false, false]);
  expect(flattenProcesses(tree).find(({ node }) => node.id === "process:2")).toMatchObject({
    place: "Task",
    node: { isInternal: true },
  });
});

test("lists a loaded page whose process is not known, which is not frozen", () => {
  const tab = { windowId: "w", id: "browser-1", title: "Docs", url: "https://d.test/" };
  const page = { webContentsId: 1, worktreePath: WORKTREE, pids: [0], isFrozen: false, tab };
  const listed: MonitorTab = { ...tab, worktreePath: WORKTREE, group: "browserPages" };
  const row = find(build([], [listed], [], [page]), `tab:w:${WORKTREE}:browser-1`);
  expect(row).toMatchObject({ label: "Docs", isPending: false });
  expect(find(build([], [listed], []), row.id).isPending).toBe(true);
});

test("a row's target is its tab, else what it is in, and a project has none", () => {
  const tree = build([proc(1, null, "zsh"), proc(2, 1, "claude")], [terminalTab]);
  const tab = { kind: "tab", tab: terminalTab };
  expect(tree[0]?.target).toBeUndefined();
  expect(find(tree, `worktree:${WORKTREE}`).target).toEqual({ kind: "worktree", path: WORKTREE });
  expect(find(tree, "terminal:t1").target).toMatchObject(tab);
  expect(find(tree, "process:2").target).toMatchObject(tab);
});

describe("flattenProcesses", () => {
  test("lists each process once, with where it is", () => {
    const tree = build(
      [proc(1, null, "zsh"), proc(2, 1, "claude"), proc(3, 2, "git")],
      [terminalTab],
    );
    expect(flattenProcesses(tree).map(({ node, place }) => [node.label, place])).toEqual([
      ["claude", "Task"],
      ["claude", "Task › claude"],
      ["git", "Task › claude"],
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
  test("sorts by the column, with rows that have no value and what is Loxel's own last", () => {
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
      "Terminal",
      "a.ts",
      "Loxel internals",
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
      total: { cpu, finishedCpu: 0, memory: 100 - cpu, disk: null },
      size: 1,
      children: [],
    });
    const sorted = [row("light", 1), row("heavy", 9)].toSorted((a, b) =>
      compareNodes(a, b, { column: "cpu", own: true, descending: true }),
    );
    expect(sorted.map(({ label }) => label)).toEqual(["heavy", "light"]);
  });
});

test("a group has the program that all of its processes are", () => {
  const programOf = (...programs: (string | undefined)[]) => {
    const processes = programs.map((program, i) => ({ ...proc(10 + i, 1, "node"), program }));
    const all = (nodes: ResourceNode[]): ResourceNode[] =>
      nodes.flatMap((node) => [node, ...all(node.children)]);
    const nodes = all(build([proc(1, null, "zsh"), ...processes]));
    const group = nodes.find(({ kind, label }) => kind === "group" && label === "node");
    expect(group).toBeDefined();
    return group?.program;
  };
  expect(programOf("vite", "vite", "vite", "vite")).toBe("vite");
  expect(programOf("vite", "vite", "vite", undefined)).toBeUndefined();
});
