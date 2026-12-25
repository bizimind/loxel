import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import type { SerializedDockview } from "dockview-react";

import { localRef } from "@/api/local-server";
import { WindowTabsSchema } from "@/api/tabs-model";

/** What the server's store holds, by the end of its key. */
const stored = new Map<string, string>();
const originalClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...originalClient,
  getStore: async (key: string) =>
    [...stored].find(([suffix]) => key.endsWith(suffix))?.[1] ?? null,
}));

const { windowTabs } = await import("./window-tabs");
const { getWorktreeUI } = await import("@/store/worktree-ui");
const { setCenterApi } = await import("@/store/tools-bar");
const { layoutKeyOf } = await import("@/store/active-worktree");
const { CENTER_LAYOUT_VERSION } = await import("@/lib/layout-key-schema");
const { createDockview } = await import("dockview-react");

const WT = localRef("/repo/wt");
type Node = SerializedDockview["grid"]["root"];

const leaf = (id: string, views: string[] = []): Node => ({
  type: "leaf",
  data: { id, views, activeView: views[0] },
  size: 1,
});
const branch = (...data: Node[]): Node => ({ type: "branch", data, size: 1 });

/** Store a layout for the worktree, as the window saved it before. */
function store(root: Node, panels: object = {}, orientation = "HORIZONTAL"): void {
  const data = { grid: { root, orientation, width: 2, height: 2 }, panels, activeGroup: "g0001" };
  stored.set(`:center:${WT.path}`, JSON.stringify({ version: CENTER_LAYOUT_VERSION, data }));
}

beforeEach(() => stored.clear());
afterEach(() => {
  setCenterApi(null);
  getWorktreeUI(WT).getState().takePendingOpens();
});

describe("windowTabs", () => {
  test("answers from the layout on screen, with the maximized group", async () => {
    const element = document.createElement("div");
    const api = createDockview(element, {
      createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    });
    api.addPanel({
      id: "a",
      component: "codeEditor",
      title: "a.ts",
      params: { filePath: "/a.ts" },
    });
    api.addPanel({
      id: "p",
      component: "browser",
      title: "App",
      params: { url: "http://localhost/" },
      position: { direction: "right" },
    });
    api.addPanel({ id: "s", component: "browser", params: { url: "", incognito: true } });
    api.addPanel({ id: "t", component: "terminal", title: "dev", params: { terminalId: "t9" } });
    setCenterApi(api, layoutKeyOf(WT));

    const [left, right] = api.groups.map((group) => group.id);
    const answer = await windowTabs(WT);
    expect(WindowTabsSchema.parse(answer)).toEqual({
      shown: true,
      maximized: null,
      layout: { arrange: "left-to-right", children: [{ group: left! }, { group: right! }] },
      tabs: [
        {
          id: "a",
          type: "code-editor",
          source: "file",
          title: "a.ts",
          active: false,
          visible: true,
          group: left!,
          filePath: "/a.ts",
        },
        {
          id: "p",
          type: "browser",
          title: "App",
          active: false,
          visible: false,
          group: right!,
          url: "http://localhost/",
        },
        {
          id: "t",
          type: "terminal",
          title: "dev",
          active: true,
          visible: true,
          group: right!,
          terminalId: "t9",
        },
      ],
    });

    api.getPanel("t")!.group.api.maximize();
    expect((await windowTabs(WT)).maximized).toBe(right!);
    api.dispose();
  });

  test("answers for a worktree not on screen with the layout it would show", async () => {
    expect(await windowTabs(WT)).toEqual({ shown: false, maximized: null, layout: null, tabs: [] });
    store(leaf("g0001", ["x"]), { x: { id: "x", contentComponent: "media", title: "x.png" } });
    expect(await windowTabs(WT)).toMatchObject({
      shown: false,
      layout: { group: "g0001" },
      tabs: [{ id: "x", type: "media", title: "x.png", active: true }],
    });
  });

  test("names the groups of a layout saved with numeric ids the same every time", async () => {
    store(branch(leaf("1", ["x"]), leaf("2")), { x: { id: "x", contentComponent: "media" } });
    const answer = await windowTabs(WT);
    const group = answer.tabs[0]?.group;
    expect(group).toMatch(/^g[0-9a-f]{4}$/);
    expect(answer.layout).toMatchObject({ children: [{ group }, {}] });
    expect(await windowTabs(WT)).toEqual(answer);
  });

  test("adds what waits there to open, with the id its tab will have", async () => {
    store(leaf("g0001", ["codeeditor-/open.ts"]), {
      "codeeditor-/open.ts": { id: "codeeditor-/open.ts", contentComponent: "codeEditor" },
    });
    const { queueOpen } = getWorktreeUI(WT).getState();
    queueOpen({ kind: "file", path: "/open.ts" });
    queueOpen({ kind: "file", path: "/plan.md" });
    queueOpen({ kind: "url", url: "http://localhost/", panelId: "browser-1" });
    queueOpen({ kind: "url", url: "http://secret/", panelId: "browser-2", incognito: true });
    queueOpen({
      kind: "terminal",
      terminal: { terminalId: "t1", cwd: "/", worktreePath: WT.path, title: "claude" },
    });
    const waiting = (await windowTabs(WT)).tabs.filter((tab) => tab.group === null);
    expect(waiting.map(({ id, type, title }) => [id, type, title])).toEqual([
      ["editor-/plan.md", "markdown-editor", "plan.md"],
      ["browser-1", "browser", "Browser"],
      ["terminal-t1", "terminal", "claude"],
    ]);
  });

  test("shows how nested splits are arranged, without splits of one part", async () => {
    const layoutOf = async (root: Node, orientation?: string) => {
      store(root, {}, orientation);
      return (await windowTabs(WT)).layout;
    };
    const [a, b, c] = [leaf("g0001"), leaf("g0002"), leaf("g0003")];
    expect(await layoutOf(branch(a, branch(b, c)))).toEqual({
      arrange: "left-to-right",
      children: [
        { group: "g0001" },
        { arrange: "top-to-bottom", children: [{ group: "g0002" }, { group: "g0003" }] },
      ],
    });
    expect(await layoutOf(branch(branch(a, b), c), "VERTICAL")).toEqual({
      arrange: "top-to-bottom",
      children: [
        { arrange: "left-to-right", children: [{ group: "g0001" }, { group: "g0002" }] },
        { group: "g0003" },
      ],
    });
    // The middle split has one part, so its parts are side by side with `a`.
    expect(await layoutOf(branch(a, branch(branch(b, c))))).toEqual({
      arrange: "left-to-right",
      children: [{ group: "g0001" }, { group: "g0002" }, { group: "g0003" }],
    });
    expect(await layoutOf(branch(a))).toEqual({ group: "g0001" });
    expect(await layoutOf(branch())).toBeNull();
  });

  test("names each kind of panel, and drops one Loxel no longer has", async () => {
    const components = ["editor", "excalidraw", "virtualDocument", "diff", "patchDiff", "compare"];
    const all = [...components, "localDb", "codingAgent"];
    store(
      leaf("g0001", all),
      Object.fromEntries(all.map((id) => [id, { id, contentComponent: id, title: id }])),
    );
    const named = (await windowTabs(WT)).tabs.map(({ type, source }) => `${type} ${source ?? ""}`);
    expect(named.map((name) => name.trim())).toEqual([
      "markdown-editor",
      "drawing",
      "code-editor virtual",
      "diff git",
      "diff patch",
      "diff files",
      "database",
    ]);
  });
});
