import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import type { DockviewApi } from "dockview-react";

import { localRef } from "@/api/local-server";
import type { RunningTerminal } from "@/api/running-terminals-model";
import type { TabsCommand } from "@/api/tabs-command-model";

// The editors' module-level caches pull in Milkdown and Excalidraw.
mock.module("@/components/editor/MarkdownEditor", () => ({
  renameEditorCacheKey: () => {},
  setEditorContent: () => {},
}));
mock.module("@/components/excalidraw-editor/ExcalidrawEditor", () => ({
  renameDrawingCacheKey: () => {},
}));

/** What the server's store holds, by key. */
const stored = new Map<string, string>();
let running: Array<Pick<RunningTerminal, "id" | "program">> = [];
let sent: Array<{ type: string; id?: string }> = [];
const actualClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...actualClient,
  getStore: async (key: string) => stored.get(key) ?? null,
  putStore: async (key: string, value: string) => void stored.set(key, value),
  getRunningTerminals: async () => running,
  sendTo: (_server: string, message: { type: string }) => void sent.push(message),
}));
const actualProjects = await import("@/store/projects");
mock.module("@/store/projects", () => ({ ...actualProjects, whenProjectsLoaded: async () => {} }));

const { createDockview } = await import("dockview-react");
const { releaseClosedPanels } = await import("@/components/dockview/closed-panels");
const { layoutSnapshot } = await import("@/components/dockview/layout-snapshot");
const { replaceSavedLayout } = await import("@/components/dockview/PersistedLayout");
const { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION, layoutSessionKey } =
  await import("@/lib/layout-key-schema");
const { WINDOW_ID } = await import("@/lib/window-id");
const { layoutKeyOf } = await import("@/store/active-worktree");
const { takeLastClosedTab } = await import("@/store/closed-tabs");
const { fileEditorKey, useEditorStateStore } = await import("@/store/editor-state");
const { setCenterApi } = await import("@/store/tools-bar");
const { getWorktreeUI } = await import("@/store/worktree-ui");
const { activeWorktreeFields, useWorktreeStore } = await import("@/store/worktrees");
const { restoreLayoutWhenAnotherGroupActivates } = await import("./center-maximize");
const { focusAreaProps } = await import("./focus-targets");
const { isPanelFocusHeld, releasePanelFocus } = await import("./focus-hold");
const { runTabsCommand } = await import("./tabs-command");
const { windowTabs } = await import("./window-tabs");

const SHOWN = localRef("/repo/shown");
const HIDDEN = localRef("/repo/hidden");
const file = (name: string) => `codeeditor-/${name}`;

let center: HTMLElement;
let dv: DockviewApi;

/** The left group a, b, c, with c in front, and to its right t1, t2, with t2 active. */
function layoutOf(element: HTMLElement): DockviewApi {
  const api = createDockview(element, {
    createComponent: ({ id }) => {
      const content = document.createElement("div");
      const input = document.createElement("input");
      input.id = `in-${id}`;
      content.append(input);
      return { element: content, init: () => {} };
    },
  });
  api.layout(1000, 600);
  for (const name of ["a", "b", "c"]) {
    api.addPanel({
      id: file(name),
      component: "codeEditor",
      title: name,
      params: { filePath: `/${name}` },
    });
  }
  for (const [index, name] of ["t1", "t2"].entries()) {
    api.addPanel({
      id: `terminal-${name}`,
      component: "terminal",
      title: name,
      params: { terminalId: name },
      ...(index === 0 ? { position: { direction: "right" }, initialWidth: 300 } : {}),
    });
  }
  return api;
}

/** Each group's tabs, in order, the one in front marked. */
async function tabsOf(worktree = SHOWN): Promise<string[]> {
  const groups = new Map<string | null, string[]>();
  for (const { group, title, visible } of (await windowTabs(worktree)).tabs) {
    groups.set(group, [...(groups.get(group) ?? []), visible ? `${title}*` : title]);
  }
  return [...groups.values()].map((titles) => titles.join(" "));
}

const run = async (command: TabsCommand, worktree = SHOWN) =>
  (await runTabsCommand(worktree, command)).failures;
const close = (tabs: string[], { force = false, worktree = SHOWN } = {}) =>
  run({ action: "close", tabs, force }, worktree);
const [left, right] = [0, 1].map((index) => () => dv.groups[index]!.id) as [
  () => string,
  () => string,
];
const endedTerminals = () =>
  sent.filter(({ type }) => type === "terminal_destroy").map(({ id }) => id);
const focusedId = () => document.activeElement?.id;

let stopReleasing: () => void;

beforeEach(() => {
  stored.clear();
  running = [];
  sent = [];
  center = document.createElement("div");
  for (const [name, value] of Object.entries(focusAreaProps("center"))) {
    center.setAttribute(name, value);
  }
  document.body.append(center);
  useWorktreeStore.setState({
    ...activeWorktreeFields(SHOWN),
    switchWorktree: async (wt) => void useWorktreeStore.setState(activeWorktreeFields(wt)),
  });
  dv = layoutOf(center);
  restoreLayoutWhenAnotherGroupActivates(dv);
  stopReleasing = releaseClosedPanels(dv, layoutKeyOf(SHOWN));
  setCenterApi(dv, layoutKeyOf(SHOWN));

  const hidden = layoutOf(document.createElement("div"));
  replaceSavedLayout(
    CENTER_LAYOUT_SCOPE,
    layoutKeyOf(HIDDEN),
    CENTER_LAYOUT_VERSION,
    layoutSnapshot(hidden),
  );
  hidden.dispose();
  stored.clear();
  document.querySelector<HTMLElement>("#in-terminal-t2")!.focus();
});

afterEach(() => {
  setCenterApi(null);
  stopReleasing();
  dv.dispose();
  center.remove();
  releasePanelFocus();
  useEditorStateStore.setState({ files: new Map() });
  getWorktreeUI(HIDDEN).getState().takePendingOpens();
  for (const worktree of [SHOWN, HIDDEN]) {
    while (takeLastClosedTab(worktree, () => false));
  }
});

describe.each([
  ["shown", SHOWN],
  ["not shown", HIDDEN],
] as const)("in a worktree that is %s", (_name, worktree) => {
  test("a tab moves to a group or beside a tab, keeping its id", async () => {
    const move = (tab: string, target: Extract<TabsCommand, { action: "move" }>["target"]) =>
      run({ action: "move", tab, target }, worktree);
    expect(await move(file("a"), { group: right() })).toEqual([]);
    expect(await tabsOf(worktree)).toEqual(["b c*", "t1 t2* a"]);
    expect(await move("terminal-t1", { group: left(), first: true })).toEqual([]);
    expect(await tabsOf(worktree)).toEqual(["t1 b c*", "t2* a"]);
    expect(await move(file("a"), { before: file("c") })).toEqual([]);
    expect(await tabsOf(worktree)).toEqual(["t1 b a c*", "t2*"]);
    expect(await move("terminal-t1", { after: file("a") })).toEqual([]);
    // The front tab of a group that is not active stays in front.
    expect(await move(file("c"), { group: left(), first: true })).toEqual([]);
    expect(await tabsOf(worktree)).toEqual(["c* b a t1", "t2*"]);
    expect((await windowTabs(worktree)).tabs.find((tab) => tab.active)?.title).toBe("t2");
  });

  test("a group merges into another, whose front tab stays unless the active one comes", async () => {
    const [first, second] = [left(), right()];
    expect(await run({ action: "merge-groups", group: first, into: second }, worktree)).toEqual([]);
    expect(await tabsOf(worktree)).toEqual(["t1 t2* a b c"]);
    expect((await windowTabs(worktree)).layout).toEqual({ group: second });
  });

  test("closing leaves out what is missing or busy, and closes the rest", async () => {
    running = [
      { id: "t1", program: "claude" },
      { id: "t2", program: null },
    ];
    expect(await close([file("a"), "gone", "terminal-t1", "terminal-t2"], { worktree })).toEqual([
      "no open tab gone in this worktree",
      "terminal-t1 stays open: claude is running in it (--force closes it anyway)",
    ]);
    expect(await tabsOf(worktree)).toEqual(["b c*", "t1*"]);
    expect(endedTerminals()).toEqual(["t2"]);
    expect(takeLastClosedTab(worktree, () => false)?.id).toBe("terminal-t2");

    expect(await close(["terminal-t1"], { worktree, force: true })).toEqual([]);
    expect(await tabsOf(worktree)).toEqual(["b c*"]);
  });

  test("an unknown tab or group changes nothing", async () => {
    const before = await tabsOf(worktree);
    const target = { group: "gone" };
    expect(await run({ action: "move", tab: file("a"), target }, worktree)).toEqual([
      "no group gone in this worktree",
    ]);
    expect(await run({ action: "move", tab: "gone", target: { group: left() } }, worktree)).toEqual(
      ["no open tab gone in this worktree"],
    );
    expect(
      await run({ action: "move", tab: file("a"), target: { after: file("a") } }, worktree),
    ).toEqual(["a tab cannot be moved next to itself"]);
    expect(await run({ action: "merge-groups", group: left(), into: left() }, worktree)).toEqual([
      `cannot merge group ${left()} into itself`,
    ]);
    expect(await tabsOf(worktree)).toEqual(before);
    expect(stored.size).toBe(0);
  });
});

describe("a worktree that is not shown", () => {
  test("is saved as it was changed, with its splits' sizes, and leaves the window alone", async () => {
    const shown = await tabsOf();
    await close([file("a")], { worktree: HIDDEN });
    const [saved] = [...stored.values()].map((value) => JSON.parse(value).data.grid);
    expect(saved).toMatchObject({ width: 1000, height: 600 });
    expect(saved.root.data.map(({ size }: { size: number }) => size)).toEqual([700, 300]);
    expect(await tabsOf()).toEqual(shown);
    expect(focusedId()).toBe("in-terminal-t2");
    expect(isPanelFocusHeld()).toBe(false);
  });

  test("keeps the changes of commands that overlap", async () => {
    // Never shown in this window, so each command reads its layout from the server.
    const FETCHED = localRef("/repo/fetched");
    const hidden = layoutOf(document.createElement("div"));
    const key = layoutSessionKey(WINDOW_ID, CENTER_LAYOUT_SCOPE, FETCHED.path);
    const data = layoutSnapshot(hidden);
    stored.set(key, JSON.stringify({ version: CENTER_LAYOUT_VERSION, data }));
    hidden.dispose();
    const options = { worktree: FETCHED, force: true };
    expect(
      await Promise.all([close(["terminal-t1"], options), close([file("a")], options)]),
    ).toEqual([[], []]);
    expect(await tabsOf(FETCHED)).toEqual(["b c*", "t2*"]);
  });

  test("a closed tab does not come back from opens of its file still waiting", async () => {
    const { queueOpen } = getWorktreeUI(HIDDEN).getState();
    for (const path of ["/a", "/new", "/new"]) queueOpen({ kind: "file", path });
    expect(await close([file("a"), file("new")], { worktree: HIDDEN })).toEqual([]);
    expect(getWorktreeUI(HIDDEN).getState().pendingOpens).toEqual([]);
  });

  test("has no maximized group", async () => {
    const [failure] = await run({ action: "maximize", target: left() }, HIDDEN);
    expect(failure).toContain("only the worktree the window shows");
    expect(await run({ action: "restore" }, HIDDEN)).toEqual([]);
  });

  test("a tab still waiting to open can be closed, but not moved", async () => {
    getWorktreeUI(HIDDEN)
      .getState()
      .queueOpen({
        kind: "terminal",
        terminal: { terminalId: "w", cwd: "/", worktreePath: HIDDEN.path },
      });
    const move: TabsCommand = { action: "move", tab: "terminal-w", target: { group: left() } };
    expect((await run(move, HIDDEN))[0]).toContain("terminal-w is in no group yet");

    running = [{ id: "w", program: "vite" }];
    expect((await close(["terminal-w"], { worktree: HIDDEN }))[0]).toContain("vite is running");
    expect(await close(["terminal-w"], { worktree: HIDDEN, force: true })).toEqual([]);
    expect(endedTerminals()).toEqual(["w"]);
    expect(getWorktreeUI(HIDDEN).getState().pendingOpens).toEqual([]);
  });

  test("is switched to by focus, which waits for its layout and what opens with it", async () => {
    getWorktreeUI(HIDDEN).getState().queueOpen({ kind: "file", path: "/late" });
    const focused = run({ action: "focus", tab: file("late") }, HIDDEN);
    // The switch: the outgoing layout unmounts, then the new one mounts and opens what waited.
    while (useWorktreeStore.getState().activeWorktree !== HIDDEN) await Promise.resolve();
    setCenterApi(null);
    const other = layoutOf(document.createElement("div"));
    setCenterApi(other, layoutKeyOf(HIDDEN));
    getWorktreeUI(HIDDEN).getState().takePendingOpens();
    other.addPanel({ id: file("late"), component: "codeEditor", inactive: true });
    expect(await focused).toEqual([]);
    expect(other.activePanel?.id).toBe(file("late"));
    other.dispose();
  });

  test("is not switched to for a tab it does not have", async () => {
    expect(await run({ action: "focus", tab: "gone" }, HIDDEN)).toEqual([
      "no open tab gone in this worktree",
    ]);
    expect(useWorktreeStore.getState().activeWorktree).toEqual(SHOWN);
  });
});

describe("in the shown worktree", () => {
  test("the user stays on their tab, with the keyboard, when another changes", async () => {
    await close([file("c")]);
    await run({ action: "move", tab: file("a"), target: { group: right() } });
    // Theirs moves: they stay on it.
    await run({ action: "move", tab: "terminal-t2", target: { group: left() } });
    expect(dv.activePanel?.id).toBe("terminal-t2");
    expect(focusedId()).toBe("in-terminal-t2");
  });

  test("typing where the keyboard is ends the hold on it", async () => {
    await close([file("a")]);
    expect(isPanelFocusHeld()).toBe(true);
    window.dispatchEvent(new Event("keydown"));
    expect(isPanelFocusHeld()).toBe(false);
  });

  test("a tab named in both forms closes once", async () => {
    expect(await close([file("a"), `${left()}/${file("a")}`])).toEqual([]);
  });

  test("no tab gets the keyboard in place of the one that closed", async () => {
    await close(["terminal-t2"]);
    expect(dv.activePanel?.id).toBe("terminal-t1");
    expect(document.activeElement).toBe(document.body);
    expect(isPanelFocusHeld()).toBe(true);
  });

  test("a tab with unsaved edits stays open, with --force too", async () => {
    const store = useEditorStateStore.getState();
    const key = fileEditorKey(SHOWN.server, "/a");
    store.openFile(key, SHOWN.server, "/a");
    store.markDirty(key);
    expect(await close([file("a"), file("b")], { force: true })).toEqual([
      `${file("a")} stays open: it has unsaved edits`,
    ]);
    expect(await tabsOf()).toEqual(["a c*", "t1 t2*"]);
  });

  test("a terminal whose program is unknown stays open", async () => {
    running = [{ id: "t1", program: undefined }];
    expect((await close(["terminal-t1"]))[0]).toContain("may be running a program");
  });

  test("a group is maximized with its front tab or the one named, and restored", async () => {
    expect(await run({ action: "maximize", target: left() })).toEqual([]);
    expect((await windowTabs(SHOWN)).maximized).toBe(left());
    expect(dv.activePanel?.id).toBe(file("c"));
    // The terminal the user typed in is hidden now.
    expect(document.activeElement).toBe(document.body);

    expect(await run({ action: "maximize", target: "terminal-t1" })).toEqual([]);
    expect((await windowTabs(SHOWN)).maximized).toBe(right());
    expect(dv.activePanel?.id).toBe("terminal-t1");
    expect(await run({ action: "restore" })).toEqual([]);
    expect(await run({ action: "restore" })).toEqual([]);
    expect((await windowTabs(SHOWN)).maximized).toBeNull();

    await run({ action: "merge-groups", group: left(), into: right() });
    expect((await run({ action: "maximize", target: "terminal-t1" }))[0]).toContain(
      "no other group to hide",
    );
  });

  test("a group stays maximized while the ones behind it change", async () => {
    dv.addPanel({ id: file("d"), component: "codeEditor", position: { direction: "below" } });
    await run({ action: "maximize", target: "terminal-t2" });
    await close([file("d")]);
    expect((await windowTabs(SHOWN)).maximized).toBe(right());
    expect(dv.activePanel?.id).toBe("terminal-t2");
  });

  test("a tab is also named by the group it is in now", async () => {
    expect(await run({ action: "focus", tab: `${left()}/${file("a")}` })).toEqual([]);
    expect(dv.activePanel?.id).toBe(file("a"));
    expect(await run({ action: "focus", tab: `${right()}/${file("a")}` })).toHaveLength(1);
  });

  test("an incognito tab is not found", async () => {
    dv.addPanel({ id: "browser-x", component: "browser", params: { incognito: true, url: "" } });
    expect(await close(["browser-x"])).toEqual(["no open tab browser-x in this worktree"]);
  });
});
