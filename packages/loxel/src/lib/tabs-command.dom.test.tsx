import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DockviewApi } from "dockview-react";

import { localRef } from "@/api/local-server";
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
/** The files written, unless `failWrites`. */
let writes: Array<{ path: string; content: string }> = [];
let failWrites = false;
let sent: Array<{ type: string; id?: string }> = [];
const actualClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...actualClient,
  getStore: async (key: string) => stored.get(key) ?? null,
  putStore: async (key: string, value: string) => void stored.set(key, value),
  writeFileContent: async (
    _server: string,
    { path, content }: { path: string; content: string },
  ) => {
    if (failWrites) throw new Error("read-only");
    writes.push({ path, content });
    return { success: true };
  },
  sendTo: (_server: string, message: { type: string }) => void sent.push(message),
}));
const actualProjects = await import("@/store/projects");
mock.module("@/store/projects", () => ({ ...actualProjects, whenProjectsLoaded: async () => {} }));

const { createDockview } = await import("dockview-react");
const { CloseTabsDialogHost } = await import("@/components/dockview/close-tabs-dialog");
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
const { activeWorktreeFields, useWorktreeStore } = await import("@/store/worktrees");
const { restoreLayoutWhenAnotherGroupActivates } = await import("./center-maximize");
const { focusAreaProps } = await import("./focus-targets");
const { isPanelFocusHeld, releasePanelFocus } = await import("./focus-hold");
const { runTabsCommand, showAndAskToClose } = await import("./tabs-command");
const { allWindowTabs, windowTabs } = await import("./window-tabs");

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
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
/** Ask to close `tabs`, which renders the question. */
const askToClose = (tabs: string[], worktree = SHOWN) =>
  act(() => runTabsCommand(worktree, { action: "close", tabs }));
/** Ask to close `tabs`, answer the question with `answer`, and wait for them to be gone. */
async function close(tabs: string[], { answer = "Close", worktree = SHOWN } = {}) {
  const { failures, asked } = await askToClose(tabs, worktree);
  expect(asked).toBe(true);
  press(answer);
  await waitFor(async () => {
    const open = (await windowTabs(worktree)).tabs;
    expect(open.filter(({ id }) => tabs.includes(id))).toHaveLength(0);
  });
  return failures;
}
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
  writes = [];
  failWrites = false;
  sent = [];
  render(<CloseTabsDialogHost />);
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
  cleanup();
  setCenterApi(null);
  stopReleasing();
  dv.dispose();
  center.remove();
  releasePanelFocus();
  useEditorStateStore.setState({ files: new Map() });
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

  test("closing asks first, and reports a tab it does not have", async () => {
    const before = await tabsOf(worktree);
    expect(await askToClose([file("a"), "gone", "terminal-t2"], worktree)).toEqual({
      failures: ["no open tab gone in this worktree"],
      asked: true,
    });
    expect(screen.getByText("Close 2 tabs?")).toBeDefined();
    press("Cancel");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await tabsOf(worktree)).toEqual(before);

    await close([file("a"), "terminal-t2"], { worktree });
    expect(await tabsOf(worktree)).toEqual(["b c*", "t1*"]);
    expect(endedTerminals()).toEqual(["t2"]);
    expect(takeLastClosedTab(worktree, () => false)?.id).toBe("terminal-t2");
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

test("the tabs of all worktrees are listed at once, shown or not", async () => {
  const tabs = await allWindowTabs(SHOWN.server, [SHOWN.path, HIDDEN.path, "/repo/none"]);
  const titlesIn = (path: string) =>
    tabs.filter((tab) => tab.worktreePath === path).map(({ title }) => title);
  expect(titlesIn(SHOWN.path)).toEqual(["a", "b", "c", "t1", "t2"]);
  expect(titlesIn(HIDDEN.path)).toEqual(["a", "b", "c", "t1", "t2"]);
  expect(titlesIn("/repo/none")).toEqual([]);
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
    const beside = (tab: string, after: string) =>
      run({ action: "move", tab, target: { after } }, FETCHED);
    expect(
      await Promise.all([beside("terminal-t1", file("c")), beside(file("a"), "terminal-t2")]),
    ).toEqual([[], []]);
    expect(await tabsOf(FETCHED)).toEqual(["b c* t1", "t2* a"]);
  });

  test("has no maximized group", async () => {
    const [failure] = await run({ action: "maximize", target: left() }, HIDDEN);
    expect(failure).toContain("only the worktree the window shows");
    expect(await run({ action: "restore" }, HIDDEN)).toEqual([]);
  });

  test("is switched to by focus, which waits for its layout", async () => {
    const focused = run({ action: "focus", tab: file("a") }, HIDDEN);
    // The switch: the outgoing layout unmounts, then the new one mounts.
    while (useWorktreeStore.getState().activeWorktree !== HIDDEN) await Promise.resolve();
    setCenterApi(null);
    const other = layoutOf(document.createElement("div"));
    setCenterApi(other, layoutKeyOf(HIDDEN));
    expect(await focused).toEqual([]);
    expect(other.activePanel?.id).toBe(file("a"));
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
    await close([file("a"), `${left()}/${file("a")}`]);
    expect(await tabsOf()).toEqual(["b c*", "t1 t2*"]);
  });

  test("no tab gets the keyboard in place of the one that closed", async () => {
    await close(["terminal-t2"]);
    expect(dv.activePanel?.id).toBe("terminal-t1");
    expect(document.activeElement).toBe(document.body);
    expect(isPanelFocusHeld()).toBe(true);
  });

  describe("a tab with unsaved edits", () => {
    const key = fileEditorKey(SHOWN.server, "/a");
    let taken: number;

    beforeEach(() => {
      taken = 0;
      const store = useEditorStateStore.getState();
      store.openFile(key, SHOWN.server, "/a");
      store.markDirty(key);
      store.registerPendingEdit(key, () => {
        taken++;
        return { content: "mine" };
      });
    });

    test("is saved, then closed", async () => {
      await close([file("a")], { answer: "Save and Close" });
      expect(writes).toEqual([{ path: "/a", content: "mine" }]);
    });

    test("is shown before the question, which can save it", async () => {
      const message = (isUnsaved: boolean) => (isUnsaved ? "Unsaved!" : "Saved");
      let closing: ReturnType<typeof showAndAskToClose> | undefined;
      act(() => {
        closing = showAndAskToClose(SHOWN, file("a"), message);
      });
      expect(await screen.findByText("Unsaved!")).toBeDefined();
      expect(dv.activePanel?.id).toBe(file("a"));
      press("Save and Close");
      expect(await closing).toBe("shown");
      expect(writes).toEqual([{ path: "/a", content: "mine" }]);
      expect(await tabsOf()).toEqual(["b c*", "t1 t2*"]);
    });

    test("is offered to be saved once its editor reports them", async () => {
      act(() => useEditorStateStore.setState({ files: new Map() }));
      const message = (isUnsaved: boolean) => (isUnsaved ? "Unsaved!" : "Nothing known");
      let closing: ReturnType<typeof showAndAskToClose> | undefined;
      act(() => {
        closing = showAndAskToClose(SHOWN, file("a"), message);
      });
      expect(await screen.findByText("Nothing known")).toBeDefined();
      act(() => {
        const store = useEditorStateStore.getState();
        store.openFile(key, SHOWN.server, "/a");
        store.markDirty(key);
      });
      expect(screen.getByText("Unsaved!")).toBeDefined();
      expect(screen.getByRole("button", { name: "Save and Close" })).toBeDefined();
      press("Cancel");
      await closing;
    });

    test("is closed without saving", async () => {
      await close([file("a")], { answer: "Discard and Close" });
      expect(writes).toEqual([]);
      // Its autosave is off, and nothing is left for the outbox to keep.
      expect(taken).toBe(1);
      expect(useEditorStateStore.getState().files.get(key)?.state).toBe("clean");
    });

    test("stays open when it cannot be saved, while the others close", async () => {
      failWrites = true;
      await askToClose([file("a"), file("b")]);
      press("Save and Close");
      await waitFor(async () => expect(await tabsOf()).toEqual(["a c*", "t1 t2*"]));
    });
  });

  test("several questions wait their turn", async () => {
    const closing = (tab: string) => runTabsCommand(SHOWN, { action: "close", tabs: [tab] });
    await act(() => Promise.all([closing(file("a")), closing(file("b"))]));
    expect(screen.getByText('Close "a"?')).toBeDefined();
    press("Cancel");
    expect(screen.getByText('Close "b"?')).toBeDefined();
    press("Close");
    await waitFor(async () => expect(await tabsOf()).toEqual(["a c*", "t1 t2*"]));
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
    expect(await run({ action: "close", tabs: ["browser-x"] })).toEqual([
      "no open tab browser-x in this worktree",
    ]);
  });
});
