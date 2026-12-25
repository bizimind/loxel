import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { DockviewApi } from "dockview-react";

import { localRef, localServerId } from "@/api/local-server";
import { type WorktreeRef, toServerId, worktreeRef } from "@/api/worktree-ref";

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
const actualClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...actualClient,
  getStore: async (key: string) => stored.get(key) ?? null,
  putStore: async (key: string, value: string) => void stored.set(key, value),
}));
const actualProjects = await import("@/store/projects");
mock.module("@/store/projects", () => ({ ...actualProjects, whenProjectsLoaded: async () => {} }));

const { createDockview } = await import("dockview-react");
const { onLoxelEvent } = await import("./loxel-events");
const { openFile, openFromInbox, openPath, openTerminal, openUrl } = await import("./open-path");
const { windowTabs } = await import("./window-tabs");
const { useProjectStore } = actualProjects;
const { setCenterApi } = await import("@/store/tools-bar");
const { layoutKeyOf } = await import("@/store/active-worktree");
const { purgeWorktreeCache } = await import("@/store/worktree-cache");
const { getIncognitoTab, useBrowserPages } = await import("@/store/browser-pages");
const { activeWorktreeFields, useWorktreeStore } = await import("@/store/worktrees");
const { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION, layoutCanonicalKey, layoutSessionKey } =
  await import("@/lib/layout-key-schema");
const { WINDOW_ID } = await import("@/lib/window-id");

const MAIN = "/repo";
const OTHER = "/repo/.worktrees/other";
const URL_TARGET = "https://example.com/pull/1";
const HERE = localServerId();
/** Another server, holding the same paths. */
const THERE = toServerId("other-server");

function emptyLayout(): DockviewApi {
  const dv = createDockview(document.createElement("div"), {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  dv.layout(1000, 600);
  return dv;
}

describe("opens from outside the window", () => {
  let shown: DockviewApi;
  let layouts: DockviewApi[];
  let openedFiles: string[];
  let switched: string[];
  let cleanups: Array<() => void>;

  /** Show `worktree` (null for Home) with an empty layout. */
  const mount = (worktree: WorktreeRef | null) => {
    shown = emptyLayout();
    layouts.push(shown);
    useWorktreeStore.setState(activeWorktreeFields(worktree));
    setCenterApi(shown, layoutKeyOf(worktree));
  };
  /** What the tabs shown are of: a file, a page or a terminal's title. */
  const shownTabs = () =>
    shown.panels.map(({ params, title }) => params?.filePath ?? params?.url ?? title);
  /** The same for a worktree's tabs, shown or not. */
  const tabsOf = async (worktree: WorktreeRef) =>
    (await windowTabs(worktree)).tabs.map(({ filePath, url, title }) => filePath ?? url ?? title);

  beforeEach(() => {
    layouts = [];
    openedFiles = [];
    switched = [];
    stored.clear();
    cleanups = [
      onLoxelEvent("loxel-open-markdown-editor", (detail) => openedFiles.push(detail.filePath)),
    ];
    useProjectStore.setState({
      projects: [
        {
          server: localServerId(),
          path: MAIN,
          isBare: false,
          worktrees: [{ path: MAIN }, { path: OTHER }],
        },
      ] as never,
    });
    useWorktreeStore.setState({
      byProject: {},
      switchWorktree: async (wt) => {
        switched.push(wt.path);
        mount(wt);
      },
    });
    mount(localRef(MAIN));
  });

  afterEach(() => {
    for (const cleanup of cleanups) cleanup();
    setCenterApi(null);
    for (const dv of layouts) dv.dispose();
    for (const path of [MAIN, OTHER, "/repo/.worktrees/fresh"]) purgeWorktreeCache(localRef(path));
    useBrowserPages.setState({ pages: {} });
  });

  test("a page for the worktree on screen opens there", async () => {
    await openUrl(HERE, MAIN, { url: URL_TARGET });

    expect(shownTabs()).toEqual([URL_TARGET]);
    expect(switched).toEqual([]);
  });

  test("a link naming no worktree opens in the worktree on screen, or in Home", async () => {
    await openUrl(HERE, null, { url: URL_TARGET });
    expect(shownTabs()).toEqual([URL_TARGET]);

    mount(null);
    await openUrl(HERE, null, { url: URL_TARGET });
    expect(shownTabs()).toEqual([URL_TARGET]);
    expect(switched).toEqual([]);
  });

  test("a link waits for Home's editor area to mount, as at a launch with the link", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    setCenterApi(null);

    const opening = openUrl(HERE, null, { url: URL_TARGET });
    // Let it run until it waits for the layout.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    mount(null);
    expect(shownTabs()).toEqual([]);
    expect(await opening).toBe(true);
    expect(shownTabs()).toEqual([URL_TARGET]);
  });

  test("a file link in Home opens in the worktree holding it, switching there", async () => {
    mount(null);

    await openPath(HERE, `${OTHER}/a.md`, { line: 3, column: 1 });

    expect(switched).toEqual([OTHER]);
    expect(shown.panels[0]?.params).toMatchObject({ filePath: `${OTHER}/a.md`, line: 3 });
  });

  test("a file link of another server opens in its worktree there, not in the one on screen", async () => {
    useProjectStore.setState({
      projects: [
        ...useProjectStore.getState().projects,
        { server: THERE, path: MAIN, isBare: false, worktrees: [{ path: MAIN }, { path: OTHER }] },
      ] as never,
    });

    await openPath(THERE, `${MAIN}/a.md`);

    expect(openedFiles).toEqual([]);
    expect(useWorktreeStore.getState().activeWorktree).toEqual(worktreeRef(THERE, MAIN));
    expect(shownTabs()).toEqual([`${MAIN}/a.md`]);
  });

  test("a link between Home's plans opens in Home, but not one of another server", async () => {
    mount(null);
    useProjectStore.setState({ homeDraftsDir: "/state/detached/home" });
    cleanups.push(() => useProjectStore.setState({ homeDraftsDir: null }));

    await openPath(THERE, "/state/detached/home/Plan.md");
    expect(openedFiles).toEqual([]);
    await openPath(HERE, "/state/detached/home/Plan.md");
    expect(openedFiles).toEqual(["/state/detached/home/Plan.md"]);
    expect(switched).toEqual([]);
  });

  test("a file link in Home to a file in no worktree opens nothing", async () => {
    mount(null);

    await openPath(HERE, "/elsewhere/notes.md");

    expect(openedFiles).toEqual([]);
    expect(shownTabs()).toEqual([]);
    expect(switched).toEqual([]);
  });

  test("with focus, opens for another worktree switch there and keep their order", async () => {
    await Promise.all([
      openFile(HERE, { filePath: `${OTHER}/a.md` }),
      openUrl(HERE, OTHER, { url: URL_TARGET }),
      openFile(HERE, { filePath: `${OTHER}/b.md` }),
    ]);

    expect(switched).toEqual([OTHER]);
    expect(shownTabs()).toEqual([`${OTHER}/a.md`, URL_TARGET, `${OTHER}/b.md`]);
  });

  test("without focus, opens for another worktree are saved in its layout at once", async () => {
    const unfocused = { focus: false };
    const terminal = { terminalId: "t1", cwd: OTHER, worktreePath: OTHER, title: "claude" };
    // All at the same time, to check that none overwrites another.
    await Promise.all([
      openTerminal(HERE, { ...terminal, ...unfocused }),
      openUrl(HERE, OTHER, { url: URL_TARGET, placement: { split: "right" }, ...unfocused }),
      openFile(HERE, { filePath: `${OTHER}/a.md`, ...unfocused }),
      openFile(HERE, { filePath: `${OTHER}/a.md`, ...unfocused }),
    ]);

    // The window is left alone.
    expect(switched).toEqual([]);
    expect(shownTabs()).toEqual([]);
    const { tabs, shown: isShown } = await windowTabs(localRef(OTHER));
    expect(isShown).toBe(false);
    expect(tabs.map(({ id }) => id).toSorted()).toEqual([
      expect.stringMatching(/^browser-/),
      `editor-${OTHER}/a.md`,
      "terminal-t1",
    ]);
    expect(new Set(tabs.map(({ group }) => group)).size).toBe(2);
    for (const { group } of tabs) expect(group).toMatch(/^g[0-9a-f]{4}$/);
    // On the server, so nothing is lost with the window.
    const row = stored.get(layoutSessionKey(WINDOW_ID, CENTER_LAYOUT_SCOPE, OTHER))!;
    const { data } = JSON.parse(row);
    expect(Object.keys(data.panels)).toHaveLength(3);
    expect(data.panels["terminal-t1"].params).toEqual({ terminalId: "t1", worktreePath: OTHER });
    expect(data.grid.width).toBeGreaterThan(0);
  });

  test("without focus, the targets of one command share their split", async () => {
    await openFile(HERE, { filePath: `${OTHER}/first.md`, focus: false });
    const placement = { split: "right" as const, batch: "b1" };
    for (const name of ["a", "b", "c"]) {
      await openFile(HERE, { filePath: `${OTHER}/${name}.md`, placement, focus: false });
    }

    const { tabs } = await windowTabs(localRef(OTHER));
    const [first, ...rest] = tabs.map(({ group }) => group);
    expect(rest).toHaveLength(3);
    expect(new Set(rest).size).toBe(1);
    expect(rest).not.toContain(first);
  });

  test("without focus, a tab is added to the layout a closed window left", async () => {
    const saved = emptyLayout();
    layouts.push(saved);
    saved.addPanel({ id: "terminal-old", component: "terminal", title: "old" });
    const layout = JSON.stringify({ version: CENTER_LAYOUT_VERSION, data: saved.toJSON() });
    stored.set(layoutCanonicalKey(CENTER_LAYOUT_SCOPE, OTHER), layout);

    await openFile(HERE, { filePath: `${OTHER}/a.md`, focus: false });

    expect(await tabsOf(localRef(OTHER))).toEqual(["old", `${OTHER}/a.md`]);
  });

  test("an incognito page's URL is kept out of the saved layout", async () => {
    await openUrl(HERE, OTHER, { url: URL_TARGET, incognito: true, focus: false });

    const row = stored.get(layoutSessionKey(WINDOW_ID, CENTER_LAYOUT_SCOPE, OTHER))!;
    expect(row).not.toContain(URL_TARGET);
    const [id] = Object.keys(JSON.parse(row).data.panels);
    expect(getIncognitoTab(id!)).toMatchObject({
      url: URL_TARGET,
      layoutKey: layoutKeyOf(localRef(OTHER)),
    });
  });

  test("a page browser control waits for loads though its worktree is not shown", async () => {
    const control = { kind: "ask", server: HERE, requestId: "r1" } as const;
    await openUrl(HERE, OTHER, { url: URL_TARGET, focus: false, panelId: "browser-1", control });

    expect(useBrowserPages.getState().pages["browser-1"]).toMatchObject({
      initialUrl: URL_TARGET,
      layoutKey: layoutKeyOf(localRef(OTHER)),
    });
    expect((await windowTabs(localRef(OTHER))).tabs.map(({ id }) => id)).toEqual(["browser-1"]);
  });

  describe("from the open inbox", () => {
    let sent: unknown[];
    const message = {
      type: "open_url" as const,
      wtPath: OTHER,
      data: { url: URL_TARGET, focus: false },
    };

    beforeEach(() => {
      sent = [];
      const send = spyOn(actualClient.wsClient, "send").mockImplementation((m) => sent.push(m));
      cleanups.push(() => send.mockRestore());
    });

    test("an open is done with once it is in its layout, and opens once", async () => {
      await openFromInbox(HERE, "in-1", message);
      const done = { type: "inbox_open_done", inboxId: "in-1" };
      expect(sent).toEqual([done]);

      // The server missed the answer: it gets it again, and no second panel opens.
      await openFromInbox(HERE, "in-1", message);
      expect(sent).toEqual([done, done]);
      expect(await tabsOf(localRef(OTHER))).toEqual([URL_TARGET]);
    });

    test("a terminal whose tab a reload already restored is not opened again", async () => {
      const terminal = { terminalId: "t1", cwd: OTHER, worktreePath: OTHER, focus: false };
      await openTerminal(HERE, terminal);
      await openFromInbox(HERE, "in-3", { type: "open_terminal", data: terminal });
      expect(await tabsOf(localRef(OTHER))).toEqual(["Terminal"]);
      expect(sent).toEqual([{ type: "inbox_open_done", inboxId: "in-3" }]);
    });

    test("one sent again while it opens opens once", async () => {
      await Promise.all([
        openFromInbox(HERE, "in-2", message),
        openFromInbox(HERE, "in-2", message),
      ]);
      expect(await tabsOf(localRef(OTHER))).toEqual([URL_TARGET]);
      expect(sent).toHaveLength(1);
    });

    test("one that fails here is left for another window", async () => {
      // In Home, a file outside every worktree has nowhere to open.
      mount(null);
      await openFromInbox(HERE, "in-4", {
        type: "open_file",
        data: { filePath: "/elsewhere/notes.md" },
      });
      expect(shownTabs()).toEqual([]);
      expect(sent).toEqual([]);
    });
  });

  test("a file of another server is never opened in this server's worktree at its path", async () => {
    await openFile(THERE, { filePath: `${OTHER}/a.md` });
    await openFile(THERE, { filePath: `${MAIN}/a.md` });

    expect(switched).toEqual([]);
    expect(shownTabs()).toEqual([]);
    expect(await tabsOf(localRef(OTHER))).toEqual([]);
  });

  test("a named worktree overrides the one holding the file", async () => {
    await openFile(HERE, { filePath: `${MAIN}/a.md`, worktreePath: OTHER });

    expect(switched).toEqual([OTHER]);
    expect(shownTabs()).toEqual([`${MAIN}/a.md`]);
  });

  test("a file with no named worktree opens in the one holding it", async () => {
    await openFile(HERE, { filePath: `${MAIN}/a.md` });

    expect(shownTabs()).toEqual([`${MAIN}/a.md`]);
  });

  test("targets keep their order while one refreshes a worktree list", async () => {
    const fresh = "/repo/.worktrees/fresh";
    const refresh = Promise.withResolvers<void>();
    const refreshStarted = Promise.withResolvers<void>();
    useWorktreeStore.setState({
      refreshProjectWorktrees: () => {
        refreshStarted.resolve();
        return refresh.promise;
      },
    });

    const first = openUrl(HERE, fresh, { url: URL_TARGET, focus: false });
    const second = openFile(HERE, { filePath: `${MAIN}/a.md` });
    await refreshStarted.promise;
    expect(shownTabs()).toEqual([]);

    refresh.resolve();
    await Promise.all([first, second]);
    expect(await tabsOf(localRef(fresh))).toEqual([URL_TARGET]);
    expect(shownTabs()).toEqual([`${MAIN}/a.md`]);
  });

  test("a failed worktree refresh still opens in the worktree the server named", async () => {
    const fresh = "/repo/.worktrees/fresh";
    useWorktreeStore.setState({
      refreshProjectWorktrees: async () => {
        throw new Error("git failed");
      },
    });

    await openUrl(HERE, fresh, { url: URL_TARGET, focus: false });

    expect(await tabsOf(localRef(fresh))).toEqual([URL_TARGET]);
  });
});
