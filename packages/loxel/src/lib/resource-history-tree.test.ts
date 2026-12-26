import { describe, expect, test } from "bun:test";

import type { HistoryUsageRow } from "@/api/resource-history-model";

import { buildHistoryTree } from "./resource-history-tree";
import type { MonitorTab, ResourceGroup, ResourceNames, ResourceNode } from "./resource-tree";

const TASK = "/repo/task";
const names: ResourceNames = {
  worktree: (path) => ({
    projectId: "p",
    project: "Repo",
    label: path === TASK ? "Task" : path,
    projectAvatar: { kind: "project", id: "p", name: "Repo" },
    avatar: { kind: "worktree", name: "task" },
  }),
  languageServer: () => ({ name: "TypeScript", languageIds: [] }),
};

function row(kind: HistoryUsageRow["kind"], fields: Partial<HistoryUsageRow>): HistoryUsageRow {
  const use = { cpu: 1, cpuPeak: 5, memory: 1, memoryPeak: 5 };
  return {
    kind,
    worktreePath: TASK,
    name: null,
    program: null,
    isRunning: true,
    ...use,
    ...fields,
  };
}

const ROWS = [
  row("project", { worktreePath: "/repo", cpuPeak: 8 }),
  row("worktree", { cpuPeak: 7 }),
  row("terminal", { name: "open", cpu: 2 }),
  row("terminal", { name: "open", program: "bun", isRunning: false }),
  row("terminal", { name: "gone", isRunning: false }),
  row("terminal", { name: "gone", program: "zsh", isRunning: false }),
  row("terminal", { name: "gone", program: "claude", cpu: 3, isRunning: false }),
  row("languageServer", { name: "ts-lsp" }),
  row("detached", { worktreePath: null, cpuPeak: 6 }),
  row("detached", { program: "node" }),
  row("loxel", { worktreePath: null, cpuPeak: 9 }),
  row("loxel", { worktreePath: null, name: "app" }),
];
const TAB: MonitorTab = {
  ...{ worktreePath: TASK, windowId: "w", id: "terminal-open", title: "my agent" },
  ...{ group: "terminals", terminalId: "open" },
};

const build = (hidden: ResourceGroup[] = []) =>
  buildHistoryTree(ROWS, { names, tabs: [TAB], hidden: new Set(hidden) });

function outline(nodes: readonly ResourceNode[], depth = 0): string[] {
  return nodes.flatMap((node) => [
    `${"  ".repeat(depth)}${node.label} ${node.total.cpu}/${node.peak?.cpu ?? "-"}${node.hasEnded ? " ended" : ""}${node.detail ? ` (${node.detail})` : ""}`,
    ...outline(node.children, depth + 1),
  ]);
}

describe("buildHistoryTree", () => {
  test("shows averages and peaks, and what has ended", () => {
    expect(outline(build())).toEqual([
      "Repo 4/8",
      "  Task 4/7",
      "    my agent 2/5",
      "      bun 1/5 ended",
      // Its title was not kept, so its programs tell which one it was.
      "    Terminal 1/5 ended (claude, zsh)",
      "      zsh 1/5 ended",
      "      claude 3/5 ended",
      "    TypeScript 1/5",
      "Detached 1/6",
      "  node 1/5 (from Task)",
      "Loxel itself 1/9",
      "  App 1/5",
    ]);
  });

  test("shows no peak for a worktree when a part of it is hidden", () => {
    expect(outline(build(["terminals"])).slice(0, 3)).toEqual([
      "Repo 1/-",
      "  Task 1/-",
      "    TypeScript 1/5",
    ]);
  });
});
