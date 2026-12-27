import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { DockviewApi, DockviewComponent } from "dockview-react";

// The editors' module-level caches pull in Milkdown and Excalidraw; the move only needs to call them.
mock.module("@/components/editor/MarkdownEditor", () => ({
  renameEditorCacheKey: () => {},
  setEditorContent: () => {},
}));
mock.module("@/components/excalidraw-editor/ExcalidrawEditor", () => ({
  renameDrawingCacheKey: () => {},
}));

let toasts: string[] = [];
mock.module("@/components/ui/toast", () => ({
  showToast: (message: string) => toasts.push(message),
}));

// The moved file's content on disk, and the writes the move makes.
let diskContent: Record<string, string> = {};
let writes: Array<{ path: string; content: string }> = [];
let failWrites = false;
const actualClient = await import("@/api/client");
const { ApiError } = await import("@/api/server-connection");
const createdDrafts: string[] = [];
mock.module("@/api/client", () => ({
  ...actualClient,
  createDetachedFile: async (wt: { path: string }) => {
    createdDrafts.push(wt.path);
    return { name: "Note 1.md", path: `/drafts/${wt.path}/Note 1.md` };
  },
  getFileContentByPath: async (_server: string, path: string) => {
    const content = diskContent[path];
    if (content === undefined) throw new ApiError("File not found", 404, "ENOENT");
    return { content };
  },
  writeFileContent: async (_server: string, options: { path: string; content: string }) => {
    if (failWrites) throw new Error("write failed");
    writes.push({ path: options.path, content: options.content });
    return { success: true };
  },
}));

const {
  createBrowser,
  createEditor,
  createTerminal,
  duplicateComparison,
  duplicatePatchDiff,
  handleFileDeleted,
  handleFileMoved,
  openBrowserTab,
  openCompareFiles,
  openFileBacked,
  openPatchDiff,
  patchDiffTitle,
} = await import("./panel-creators");
const { setCenterApi } = await import("@/store/tools-bar");
const { layoutKeyOf } = await import("@/store/active-worktree");
const { fileEditorKey, useEditorStateStore, viewEditorKey } = await import("@/store/editor-state");
const { localServerId, localRef } = await import("@/api/local-server");
const { toServerId } = await import("@/api/worktree-ref");
const TEST_SERVER = localServerId();
/** The editor key of a file's own tab. */
const fk = (path: string) => fileEditorKey(TEST_SERVER, path);
const { activeWorktreeFields, useWorktreeStore } = await import("@/store/worktrees");
const { useProjectStore } = await import("@/store/projects");

/** A center dockview with two groups: `left` (a.ts, b.ts) and `right` (c.ts). */
function setup() {
  const element = document.createElement("div");
  document.body.append(element);
  const dockview = new DockviewComponent(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  dockview.layout(800, 600);
  const api = new DockviewApi(dockview);
  const addFile = (
    filePath: string,
    position?: Parameters<DockviewApi["addPanel"]>[0]["position"],
  ) =>
    api.addPanel({
      id: `codeeditor-${filePath}`,
      component: "codeEditor",
      params: { filePath },
      title: filePath.split("/").pop(),
      position,
    });
  const a = addFile("/repo/a.ts");
  const b = addFile("/repo/b.ts", { referencePanel: a.id, direction: "within" });
  const c = addFile("/repo/c.ts", { referencePanel: a.id, direction: "right" });
  setCenterApi(api, layoutKeyOf(useWorktreeStore.getState().activeWorktree));
  return { api, a, b, c };
}

function tabIds(api: DockviewApi, groupIndex: number) {
  return api.groups[groupIndex]!.panels.map((p) => p.id);
}

// Most panels belong to a worktree, so the tests run in one; Home's test leaves it.
beforeEach(() => useWorktreeStore.setState(activeWorktreeFields(localRef("/repo"))));

afterEach(() => {
  useWorktreeStore.setState(activeWorktreeFields(null));
  setCenterApi(null);
  document.body.innerHTML = "";
  useEditorStateStore.setState({ files: new Map() });
  diskContent = {};
  writes = [];
  failWrites = false;
  toasts = [];
});

describe("handleFileMoved", () => {
  test("replaces a background tab in place without activating it", async () => {
    const { api, a, c } = setup();
    a.api.setActive();
    expect(api.activePanel?.id).toBe("codeeditor-/repo/a.ts");

    await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts");

    expect(tabIds(api, 0)).toEqual(["codeeditor-/repo/a.ts", "codeeditor-/repo/renamed.ts"]);
    expect(api.activePanel?.id).toBe("codeeditor-/repo/a.ts");
    expect(c.group.activePanel?.id).toBe("codeeditor-/repo/c.ts");
  });

  test("keeps a renamed active tab active", async () => {
    const { api, a } = setup();
    a.api.setActive();

    await handleFileMoved(TEST_SERVER, "/repo/a.ts", "/repo/renamed.ts");

    expect(tabIds(api, 0)).toEqual(["codeeditor-/repo/renamed.ts", "codeeditor-/repo/b.ts"]);
    expect(api.activePanel?.id).toBe("codeeditor-/repo/renamed.ts");
  });

  test("shows the renamed tab in an inactive group without activating that group", async () => {
    const { api, b, c } = setup();
    b.api.setActive();
    c.api.setActive();
    expect(api.activeGroup).toBe(c.group);

    await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts");

    const left = api.groups[0]!;
    expect(left.activePanel?.id).toBe("codeeditor-/repo/renamed.ts");
    expect(api.activeGroup).toBe(c.group);
    expect(api.activePanel?.id).toBe("codeeditor-/repo/c.ts");
  });

  test("keeps a group that held only the renamed tab", async () => {
    const { api } = setup();

    await handleFileMoved(TEST_SERVER, "/repo/c.ts", "/repo/renamed.ts");

    expect(api.groups).toHaveLength(2);
    expect(tabIds(api, 1)).toEqual(["codeeditor-/repo/renamed.ts"]);
  });

  test("drops the old tab when the new path is already open", async () => {
    const { api, a } = setup();
    a.api.setActive();

    await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/c.ts");

    expect(tabIds(api, 0)).toEqual(["codeeditor-/repo/a.ts"]);
    expect(tabIds(api, 1)).toEqual(["codeeditor-/repo/c.ts"]);
    expect(api.activePanel?.id).toBe("codeeditor-/repo/a.ts");
  });

  test("marks the old editor entry as moving while the tab is replaced", async () => {
    setup();
    useEditorStateStore.getState().openFile(fk("/repo/b.ts"), TEST_SERVER, "/repo/b.ts");

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(true);

    expect(useEditorStateStore.getState().files.get(fk("/repo/b.ts"))?.movedTo).toBe(
      "/repo/renamed.ts",
    );
  });

  /** An open, dirty editor on `/repo/b.ts` whose last clean content was `base`. */
  function dirtyEditor(base: string, edited: string) {
    const store = useEditorStateStore.getState();
    store.openFile(fk("/repo/b.ts"), TEST_SERVER, "/repo/b.ts");
    store.setBaseContent(fk("/repo/b.ts"), base);
    store.markDirty(fk("/repo/b.ts"));
    store.registerPendingEdit(fk("/repo/b.ts"), () => ({ content: edited }));
  }

  test("writes unsaved edits to the new path when the file there is unchanged", async () => {
    setup();
    dirtyEditor("a\nb\n", "a\nb\nmine\n");
    diskContent["/repo/renamed.ts"] = "a\nb\n";

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(true);
    await Bun.sleep(0);

    expect(writes).toEqual([{ path: "/repo/renamed.ts", content: "a\nb\nmine\n" }]);
  });

  test("merges unsaved edits onto a change made at the new path after the move", async () => {
    setup();
    dirtyEditor("a\nb\nc\n", "a\nb\nc\nmine\n");
    diskContent["/repo/renamed.ts"] = "theirs\na\nb\nc\n";

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(true);
    await Bun.sleep(0);

    expect(writes).toEqual([{ path: "/repo/renamed.ts", content: "theirs\na\nb\nc\nmine\n" }]);
  });

  test("leaves the tab on its old path, shown deleted, when the edits conflict", async () => {
    const { api } = setup();
    dirtyEditor("a\n", "mine\n");
    diskContent["/repo/renamed.ts"] = "theirs\n";

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(false);

    expect(writes).toEqual([]);
    expect(api.getPanel("codeeditor-/repo/b.ts")).toBeDefined();
    expect(api.getPanel("codeeditor-/repo/renamed.ts")).toBeUndefined();
    const entry = useEditorStateStore.getState().files.get(fk("/repo/b.ts"));
    expect(entry?.movedTo).toBeNull();
    expect(entry?.deleted).toBe(true);
  });

  test("keeps a tab with unsaved edits when the new path is already open", async () => {
    const { api } = setup();
    dirtyEditor("a\n", "a\nmine\n");

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/c.ts")).toBe(false);

    expect(writes).toEqual([]);
    expect(api.getPanel("codeeditor-/repo/b.ts")).toBeDefined();
    expect(api.getPanel("codeeditor-/repo/c.ts")).toBeDefined();
    const entry = useEditorStateStore.getState().files.get(fk("/repo/b.ts"));
    expect(entry?.deleted).toBe(true);
    expect(entry?.movedTo).toBeNull();
  });

  test("keeps the tab and its edits when writing them to the new path fails", async () => {
    const { api } = setup();
    dirtyEditor("a\n", "a\nmine\n");
    diskContent["/repo/renamed.ts"] = "a\n";
    failWrites = true;

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(false);

    expect(api.getPanel("codeeditor-/repo/b.ts")).toBeDefined();
    expect(api.getPanel("codeeditor-/repo/renamed.ts")).toBeUndefined();
    const entry = useEditorStateStore.getState().files.get(fk("/repo/b.ts"));
    expect(entry?.movedTo).toBeNull();
    expect(entry?.deleted).toBe(true);
  });

  test("does not overwrite a changed new path when the editor has no merge base", async () => {
    const { api } = setup();
    const store = useEditorStateStore.getState();
    // Typed into before its first load resolved: dirty, but never reconciled with disk.
    store.openFile(fk("/repo/b.ts"), TEST_SERVER, "/repo/b.ts");
    store.markDirty(fk("/repo/b.ts"));
    store.registerPendingEdit(fk("/repo/b.ts"), () => ({ content: "mine\n" }));
    diskContent["/repo/renamed.ts"] = "theirs\n";

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(false);

    expect(writes).toEqual([]);
    expect(api.getPanel("codeeditor-/repo/b.ts")).toBeDefined();
    expect(useEditorStateStore.getState().files.get(fk("/repo/b.ts"))?.deleted).toBe(true);
  });

  test("treats a save of ours that landed before the move as our own version", async () => {
    setup();
    dirtyEditor("a\n", "a\nmore\nmore again\n");
    const store = useEditorStateStore.getState();
    store.registerEditorCallbacks(
      fk("/repo/b.ts"),
      () => "a\nmore\n",
      () => null,
    );
    store.markSaving(fk("/repo/b.ts"), "n1"); // snapshot "a\nmore\n", written before the move
    diskContent["/repo/renamed.ts"] = "a\nmore\n";

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(true);
    await Bun.sleep(0);

    expect(writes).toEqual([{ path: "/repo/renamed.ts", content: "a\nmore\nmore again\n" }]);
  });

  test("handles the same move once when it is reported twice at the same time", async () => {
    const { api } = setup();
    dirtyEditor("a\n", "a\nmine\n");
    diskContent["/repo/renamed.ts"] = "a\n";

    const results = await Promise.all([
      handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts"),
      handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts", { announce: true }),
    ]);

    expect(results).toEqual([true, false]);
    expect(writes).toHaveLength(1);
    expect(api.getPanel("codeeditor-/repo/renamed.ts")?.params?.movedFrom).toBeUndefined();
  });

  test("closes the old entry when the new path is already open, and reports no replacement", async () => {
    setup();
    useEditorStateStore.getState().openFile(fk("/repo/b.ts"), TEST_SERVER, "/repo/b.ts");

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/c.ts")).toBe(false);

    expect(useEditorStateStore.getState().files.has(fk("/repo/b.ts"))).toBe(false);
  });

  test("records the old path on the new tab only when the move is announced", async () => {
    const { api } = setup();

    await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts", { announce: true });
    await handleFileMoved(TEST_SERVER, "/repo/c.ts", "/repo/quiet.ts");

    expect(api.getPanel("codeeditor-/repo/renamed.ts")?.params?.movedFrom).toBe("/repo/b.ts");
    expect(api.getPanel("codeeditor-/repo/quiet.ts")?.params?.movedFrom).toBeUndefined();
  });

  test("leaves a tab in conflict on its old path, without writing anything", async () => {
    const { api } = setup();
    const store = useEditorStateStore.getState();
    store.openFile(fk("/repo/b.ts"), TEST_SERVER, "/repo/b.ts");
    store.markDirty(fk("/repo/b.ts"));
    store.handleDiskChange(fk("/repo/b.ts"), [], "theirs");
    expect(useEditorStateStore.getState().files.get(fk("/repo/b.ts"))?.state).toBe("diverged");

    expect(await handleFileMoved(TEST_SERVER, "/repo/b.ts", "/repo/renamed.ts")).toBe(false);

    expect(api.getPanel("codeeditor-/repo/b.ts")).toBeDefined();
    expect(api.getPanel("codeeditor-/repo/renamed.ts")).toBeUndefined();
    expect(writes).toEqual([]);
  });

  test("is a no-op for a path with no tab", async () => {
    setup();
    expect(await handleFileMoved(TEST_SERVER, "/repo/none.ts", "/repo/renamed.ts")).toBe(false);
  });
});

describe("placement", () => {
  const ids = (panels: { id: string }[]) => panels.map((p) => p.id);

  test("only panels that need no worktree open in Home", () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    const { api } = setup();

    openCompareFiles("/repo/a.ts", "/repo/b.ts");
    openFileBacked("codeEditor", "/repo/d.ts");
    createBrowser("https://example.com");

    expect(api.panels.some((p) => p.id.startsWith("compare-"))).toBe(false);
    expect(api.getPanel("codeeditor-/repo/d.ts")).toBeUndefined();
    expect(api.panels.some((p) => p.id.startsWith("browser-"))).toBe(true);
  });

  test("a Home plan is one of Home's drafts, belonging to no worktree", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    const { api } = setup();

    await createEditor();

    expect(createdDrafts.at(-1)).toBe("home");
    expect(api.getPanel("editor-/drafts/home/Note 1.md")?.params).toEqual({
      filePath: "/drafts/home/Note 1.md",
    });
  });

  test("a Home terminal starts in the home directory and belongs to no worktree", () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    useProjectStore.setState({ homeDir: "/Users/me" });
    const { api } = setup();

    createTerminal({ terminalId: "t" });

    expect(api.getPanel("terminal-t")?.params).toEqual({ terminalId: "t", cwd: "/Users/me" });
    useProjectStore.setState({ homeDir: null });
  });

  test("a new panel opens as a tab in the active tab's group by default", () => {
    const { api, a } = setup();
    a.api.setActive();

    createTerminal({ terminalId: "t" });

    expect(ids(a.group.panels)).toEqual([a.id, "codeeditor-/repo/b.ts", "terminal-t"]);
    expect(api.activePanel?.id).toBe("terminal-t");
  });

  test("split opens a new group beside the active tab", () => {
    const { api, a } = setup();
    a.api.setActive();

    createTerminal({ terminalId: "t", placement: { split: "down" } });

    const terminal = api.getPanel("terminal-t")!;
    expect(api.groups).toHaveLength(3);
    expect(ids(terminal.group.panels)).toEqual(["terminal-t"]);
    expect(ids(a.group.panels)).toEqual([a.id, "codeeditor-/repo/b.ts"]);
  });

  test("group names a tab by title or by file path", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    createTerminal({ terminalId: "t1", placement: { group: { name: "c.ts" } } });
    createTerminal({
      terminalId: "t2",
      placement: { group: { name: "missing", path: "/repo/c.ts" } },
    });

    expect(ids(c.group.panels)).toEqual([c.id, "terminal-t1", "terminal-t2"]);
    expect(api.activePanel?.id).toBe("terminal-t2");
    expect(toasts).toEqual([]);
  });

  test("a group naming no open tab falls back to the active tab, with a toast", () => {
    const { a } = setup();
    a.api.setActive();

    createTerminal({ terminalId: "t", placement: { group: { name: "nope" } } });

    expect(ids(a.group.panels)).toContain("terminal-t");
    expect(toasts).toEqual([`No open tab matches "nope"; placed by the active tab instead`]);
  });

  test("replace takes the reference tab's place and closes it", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    createTerminal({ terminalId: "t", placement: { replace: true } });
    expect(ids(api.groups[0]!.panels)).toEqual(["terminal-t", "codeeditor-/repo/b.ts"]);

    createTerminal({ terminalId: "u", placement: { replace: true, group: { name: "c.ts" } } });
    expect(api.getPanel(c.id)).toBeUndefined();
    expect(ids(api.groups[1]!.panels)).toEqual(["terminal-u"]);
  });

  test("an open file's tab is moved where the placement asks", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    openFileBacked("codeEditor", "/repo/c.ts", { placement: { group: { name: "a.ts" } } });

    expect(api.groups).toHaveLength(1);
    expect(ids(a.group.panels)).toEqual([a.id, "codeeditor-/repo/b.ts", c.id]);
    expect(api.activePanel?.id).toBe(c.id);
  });

  test("an open file's tab splits off or replaces the reference tab", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    openFileBacked("codeEditor", "/repo/b.ts", { placement: { split: "right" } });
    const b = api.getPanel("codeeditor-/repo/b.ts")!;
    expect(api.groups).toHaveLength(3);
    expect(ids(b.group.panels)).toEqual([b.id]);
    expect(ids(a.group.panels)).toEqual([a.id]);

    openFileBacked("codeEditor", "/repo/b.ts", {
      placement: { replace: true, group: { name: "c.ts" } },
    });
    expect(api.getPanel(c.id)).toBeUndefined();
    expect(ids(api.getPanel(b.id)!.group.panels)).toEqual([b.id]);
    expect(api.activePanel?.id).toBe(b.id);
  });

  test("a tab placed relative to itself stays put unless split off its group", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    openFileBacked("codeEditor", "/repo/a.ts", { placement: { replace: true } });
    expect(ids(a.group.panels)).toEqual([a.id, "codeeditor-/repo/b.ts"]);
    expect(api.activePanel?.id).toBe(a.id);

    c.api.setActive();
    openFileBacked("codeEditor", "/repo/c.ts", { placement: { split: "down" } });
    expect(api.groups).toHaveLength(2);
    expect(ids(api.getPanel(c.id)!.group.panels)).toEqual([c.id]);

    openFileBacked("codeEditor", "/repo/a.ts", { placement: { split: "up" } });
    expect(api.groups).toHaveLength(3);
    expect(ids(api.getPanel(a.id)!.group.panels)).toEqual([a.id]);
    expect(api.activePanel?.id).toBe(a.id);
  });

  test("without focus a new panel opens in the background, leaving the active tab and group", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    createTerminal({ terminalId: "t", focus: false });
    expect(ids(a.group.panels)).toEqual([a.id, "codeeditor-/repo/b.ts", "terminal-t"]);
    expect(api.activePanel?.id).toBe(a.id);

    createTerminal({ terminalId: "u", focus: false, placement: { group: { name: "c.ts" } } });
    expect(ids(c.group.panels)).toEqual([c.id, "terminal-u"]);
    expect(c.group.activePanel?.id).toBe(c.id);
    expect(api.activePanel?.id).toBe(a.id);
  });

  test("without focus a split shows the panel in its new group but keeps the active group", () => {
    const { api, a } = setup();
    a.api.setActive();

    createTerminal({ terminalId: "t", focus: false, placement: { split: "down" } });

    const terminal = api.getPanel("terminal-t")!;
    expect(terminal.group.activePanel).toBe(terminal);
    expect(api.activeGroup).toBe(a.group);
    expect(api.activePanel?.id).toBe(a.id);
  });

  test("without focus an open file's tab is neither activated nor, unplaced, moved", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    openFileBacked("codeEditor", "/repo/b.ts", { focus: false });
    expect(api.activePanel?.id).toBe(a.id);
    expect(a.group.activePanel?.id).toBe(a.id);

    openFileBacked("codeEditor", "/repo/c.ts", {
      focus: false,
      placement: { group: { name: "a.ts" } },
    });
    expect(ids(a.group.panels)).toContain(c.id);
    expect(api.activeGroup).toBe(a.group);
  });

  test("without focus a replace in another group keeps the active tab", () => {
    const { api, a, c } = setup();
    a.api.setActive();

    createTerminal({
      terminalId: "t",
      focus: false,
      placement: { replace: true, group: { name: "c.ts" } },
    });

    expect(api.getPanel(c.id)).toBeUndefined();
    expect(api.activeGroup).toBe(a.group);
    expect(api.activePanel?.id).toBe(a.id);

    openFileBacked("codeEditor", "/repo/b.ts", {
      focus: false,
      placement: { replace: true, group: { name: "Terminal" } },
    });
    expect(api.getPanel("terminal-t")).toBeUndefined();
    expect(api.activePanel?.id).toBe(a.id);
  });

  test("a batch's first panel is placed as asked and the rest join its group", () => {
    const { api } = setup();
    const placement = { split: "right" as const, batch: "b1" };

    createBrowser("https://example.com/1", { placement });
    openFileBacked("codeEditor", "/repo/new.ts", { placement });
    createBrowser("https://example.com/2", { placement });

    expect(api.groups).toHaveLength(3);
    const last = api.groups[2]!.panels;
    expect(last).toHaveLength(3);
    expect(last[1]!.id).toBe("codeeditor-/repo/new.ts");
  });

  test("without focus a batch keeps the active tab and still shares one group", () => {
    const { api, a } = setup();
    a.api.setActive();
    const placement = { split: "right" as const, batch: "b2" };

    createBrowser("https://example.com/1", { placement, focus: false });
    createBrowser("https://example.com/2", { placement, focus: false });

    expect(api.activePanel?.id).toBe(a.id);
    expect(api.groups).toHaveLength(3);
    expect(api.groups.map((g) => g.panels.length).toSorted((x, y) => x - y)).toEqual([1, 2, 2]);
  });

  test("an open file in a batch moves to the batch's group", () => {
    const { api, c } = setup();
    const placement = { split: "down" as const, batch: "b3" };

    createBrowser("https://example.com", { placement });
    openFileBacked("codeEditor", "/repo/a.ts", { placement });

    const moved = api.getPanel("codeeditor-/repo/a.ts")!;
    const browser = api.panels.find((p) => p.id.startsWith("browser-"))!;
    expect(moved.group).toBe(browser.group);
    expect(moved.group).not.toBe(c.group);
  });

  test("another batch, or another layout, starts its own group", () => {
    const { api } = setup();

    createBrowser("https://example.com/1", { placement: { split: "right", batch: "b4" } });
    createBrowser("https://example.com/2", { placement: { split: "right", batch: "b5" } });
    expect(api.groups).toHaveLength(4);

    const other = setup();
    createBrowser("https://example.com/3", { placement: { split: "right", batch: "b5" } });
    expect(other.api.groups).toHaveLength(3);
  });

  test("without focus a browser tab added behind the active tab leaves its content shown", () => {
    const { api, a } = setup();
    a.api.setActive();
    const content = a.view.content.element;
    expect(content.isConnected).toBe(true);

    createBrowser("https://example.com", { focus: false });

    expect(api.activePanel).toBe(a);
    expect(content.isConnected).toBe(true);
  });

  test("without focus an open tab split off elsewhere keeps the active tab and group", () => {
    const { api, a, c } = setup();
    c.api.setActive();

    openFileBacked("codeEditor", "/repo/b.ts", { focus: false, placement: { split: "right" } });

    const b = api.getPanel("codeeditor-/repo/b.ts")!;
    expect(ids(b.group.panels)).toEqual([b.id]);
    expect(b.group.activePanel).toBe(b);
    expect(api.activePanel).toBe(c);
    expect(api.activeGroup).toBe(c.group);

    openFileBacked("codeEditor", "/repo/a.ts", {
      focus: false,
      placement: { split: "down", group: { name: "c.ts" } },
    });
    expect(api.getPanel(a.id)!.group).not.toBe(c.group);
    expect(api.activePanel).toBe(c);
  });
});

describe("openBrowserTab", () => {
  test("opens a background tab right after the source tab", () => {
    const { api, a } = setup();
    a.api.setActive();

    openBrowserTab("https://example.com/one", { sourcePanelId: a.id });

    const ids = tabIds(api, 0);
    expect(ids).toHaveLength(3);
    expect(ids[0]).toBe(a.id);
    expect(api.getPanel(ids[1]!)?.params).toEqual({ url: "https://example.com/one" });
    expect(ids[2]).toBe("codeeditor-/repo/b.ts");
    expect(api.groups[0]!.activePanel?.id).toBe(a.id);
  });

  test("keeps tabs opened one after another in order", () => {
    const { api, a } = setup();

    openBrowserTab("https://example.com/one", { sourcePanelId: a.id });
    openBrowserTab("https://example.com/two", { sourcePanelId: a.id });

    const urls = api.groups[0]!.panels.map((p) => (p.params as { url?: string }).url);
    expect(urls).toEqual([
      undefined,
      "https://example.com/one",
      "https://example.com/two",
      undefined,
    ]);
  });

  test("focuses the new tab when asked to", () => {
    const { api, a } = setup();

    openBrowserTab("https://example.com/one", { sourcePanelId: a.id, activate: true });

    expect(api.groups[0]!.activePanel?.params).toEqual({ url: "https://example.com/one" });
  });
});

describe("file moves and deletions on another server", () => {
  const THERE = toServerId("other-server");

  test("leave this server's tabs at the same path", async () => {
    const { api } = setup();

    expect(await handleFileMoved(THERE, "/repo/b.ts", "/repo/renamed.ts")).toBe(false);
    handleFileDeleted(THERE, "/repo/a.ts");

    expect(tabIds(api, 0)).toEqual(["codeeditor-/repo/a.ts", "codeeditor-/repo/b.ts"]);
  });
});

describe("compare panel sides of a deleted or moved file", () => {
  test("are marked deleted, while the file's own tab is closed", () => {
    setup();
    const store = useEditorStateStore.getState();
    store.openFile(fk("/repo/a.ts"), TEST_SERVER, "/repo/a.ts");
    store.openFile(viewEditorKey("compare-1:old"), TEST_SERVER, "/repo/a.ts");
    store.openFile(viewEditorKey("compare-1:new"), TEST_SERVER, "/repo/c.ts");

    handleFileDeleted(TEST_SERVER, "/repo/a.ts");

    const { files } = useEditorStateStore.getState();
    expect(files.has(fk("/repo/a.ts"))).toBe(false);
    expect(files.get(viewEditorKey("compare-1:old"))?.deleted).toBe(true);
    expect(files.get(viewEditorKey("compare-1:new"))?.deleted).toBe(false);
  });

  test("are marked deleted when their file moves, even with no tab open on it", async () => {
    setup();
    useEditorStateStore
      .getState()
      .openFile(viewEditorKey("compare-1:old"), TEST_SERVER, "/repo/dir/x.ts");

    expect(await handleFileMoved(TEST_SERVER, "/repo/dir/x.ts", "/repo/y.ts")).toBe(false);

    expect(useEditorStateStore.getState().files.get(viewEditorKey("compare-1:old"))?.deleted).toBe(
      true,
    );
  });
});

describe("compare panels", () => {
  test("every comparison opens its own panel, and a split duplicates the one it starts from", () => {
    const { api } = setup();
    openCompareFiles("/repo/a.ts", "/repo/b.ts");
    openCompareFiles("/repo/a.ts", "/repo/b.ts");
    const compares = () => api.panels.filter((p) => p.id.startsWith("compare-"));
    expect(compares()).toHaveLength(2);

    const source = compares()[0]!;
    source.api.setActive();
    duplicateComparison({ split: "right" });

    expect(compares()).toHaveLength(3);
    expect(compares()[2]!.params).toMatchObject({ oldPath: "/repo/a.ts", newPath: "/repo/b.ts" });
  });

  test("a split from a panel that is not a comparison opens nothing", () => {
    const { api, a } = setup();
    a.api.setActive();
    duplicateComparison({ split: "right" });
    expect(api.panels.some((p) => p.id.startsWith("compare-"))).toBe(false);
  });
});

describe("patch diff panels", () => {
  const PATCH = "--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b\n";
  const patchPanels = (api: DockviewApi) => api.panels.filter((p) => p.id.startsWith("patchdiff-"));

  test("open a patch in its own panel, and focus it when the same block opens again", () => {
    const { api, a } = setup();
    a.api.setActive();
    openPatchDiff({ patch: PATCH, sourcePath: "docs/notes.md" });

    const [panel] = patchPanels(api);
    expect(panel?.view.contentComponent).toBe("patchDiff");
    expect(panel?.title).toBe("app.ts patch");
    expect(panel?.params).toEqual({ patch: PATCH, sourcePath: "docs/notes.md" });
    expect(api.activePanel).toBe(panel);
    // Opened as a tab next to the markdown editor it came from.
    expect(panel?.group).toBe(a.group);

    a.api.setActive();
    openPatchDiff({ patch: PATCH, sourcePath: "docs/notes.md" });
    expect(patchPanels(api)).toHaveLength(1);
    expect(api.activePanel).toBe(panel);

    // Edited text is another patch: a panel of its own, the first keeps what it opened with.
    openPatchDiff({ patch: `${PATCH}+c\n`, sourcePath: "docs/notes.md" });
    expect(patchPanels(api)).toHaveLength(2);
    expect(panel?.params?.patch).toBe(PATCH);
  });

  test("a split duplicates the patch panel it starts from", () => {
    const { api } = setup();
    openPatchDiff({ patch: PATCH, sourcePath: "docs/notes.md" });
    duplicatePatchDiff({ split: "right" });

    const panels = patchPanels(api);
    expect(panels).toHaveLength(2);
    expect(panels[1]!.params).toEqual(panels[0]!.params);
    expect(panels[1]!.group).not.toBe(panels[0]!.group);
  });

  test("a split from a panel that is not a patch opens nothing", () => {
    const { api, a } = setup();
    a.api.setActive();
    duplicatePatchDiff({ split: "right" });
    expect(patchPanels(api)).toHaveLength(0);
  });

  test("the title names the patch's one file, or else the markdown file it came from", () => {
    const sourcePath = "docs/notes.md";
    expect(patchDiffTitle({ patch: PATCH, sourcePath })).toBe("app.ts patch");
    const twoFiles = `${PATCH}--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-x\n+y\n`;
    expect(patchDiffTitle({ patch: twoFiles, sourcePath })).toBe("notes.md patch");
    expect(patchDiffTitle({ patch: "-old\n+new\n", sourcePath })).toBe("notes.md patch");
  });
});
