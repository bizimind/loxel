import { afterEach, expect, mock, test } from "bun:test";

import { cleanup, render } from "@testing-library/react";

import type { ResourceNode, ResourceNodeKind } from "@/lib/resource-tree";

mock.module("@/queries/use-running-terminals", () => ({
  useRunningTerminals: () => [{ id: "t1", knownProgram: "claude" }, { id: "t2" }],
}));
const { ResourceIcon } = await import("./ResourceIcon");

afterEach(cleanup);

const usage = { cpu: 0, finishedCpu: 0, memory: 0, disk: null };

function iconOf(kind: ResourceNodeKind, label: string, rest: Partial<ResourceNode> = {}) {
  const node = { id: "n", kind, label, total: usage, own: usage, children: [], size: 1, ...rest };
  const { container } = render(<ResourceIcon node={node} />);
  return {
    src: container.querySelector("img")?.getAttribute("src"),
    hasBadge: container.querySelector('[data-kind="terminal"]') !== null,
  };
}

test("a terminal has its tab's icon", () => {
  expect(iconOf("terminal", "dev", { terminalId: "t1" })).toEqual({
    src: "./terminal-icons/claude.svg",
    hasBadge: true,
  });
  expect(iconOf("terminal", "dev", { terminalId: "t2" }).src).toBeUndefined();
});

test("a process has the logo of its program, without the badge", () => {
  expect(iconOf("process", "node", { program: "vite" })).toEqual({
    src: "./icons/vite_dark.svg",
    hasBadge: false,
  });
});

test("a row with only a name has the logo or file icon of that name", () => {
  expect(iconOf("tool", "git").src).toBe("./terminal-icons/git.svg");
  expect(iconOf("process", "zsh").src).toBe("./icons/shell_dark.svg");
  expect(iconOf("process", "my-tool").src).toBeUndefined();
});

test("a language server has its language's icon, whatever runs it", () => {
  const languageServer = { name: "go-lsp", worktreePath: null };
  const { src } = iconOf("languageServer", "Go", { languageServer, program: "node" });
  expect(src).toBe("./icons/go_dark.svg");
});
