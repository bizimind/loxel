import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { localRef, localServerId } from "@/api/local-server";
import { toServerId, worktreeRef } from "@/api/worktree-ref";

const actualProjects = await import("@/store/projects");
mock.module("@/store/projects", () => ({ ...actualProjects, whenProjectsLoaded: async () => {} }));

const { onLoxelEvent } = await import("./loxel-events");
const {
  dispatchPendingOpen,
  openFile,
  openFromInbox,
  openPath,
  openUrl,
  dropInboxOpen,
  showLinked,
} = await import("./open-path");
const { isPanelFocusHeld, releasePanelFocus } = await import("./focus-hold");
const client = await import("@/api/client");
const toast = await import("@/components/ui/toast");
const { wsClient } = client;
const { useProjectStore } = actualProjects;
const { setCenterApi } = await import("@/store/tools-bar");
const { HOME_LAYOUT_KEY, layoutKeyOf } = await import("@/store/active-worktree");
const { getWorktreeUI } = await import("@/store/worktree-ui");
const { activeWorktreeFields, useWorktreeStore } = await import("@/store/worktrees");

const MAIN = "/repo";
const OTHER = "/repo/.worktrees/other";
const URL_TARGET = "https://example.com/pull/1";
const HERE = localServerId();
/** Another server, holding the same paths. */
const THERE = toServerId("other-server");

describe("opens from outside the window", () => {
  let created: Array<{ url?: string; focus?: boolean }>;
  let openedFiles: string[];
  let switched: string[];
  let cleanups: Array<() => void>;

  beforeEach(() => {
    created = [];
    openedFiles = [];
    switched = [];
    cleanups = [
      onLoxelEvent("loxel-create-browser", (detail) => created.push(detail)),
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
      ...activeWorktreeFields(localRef(MAIN)),
      switchWorktree: async (wt) => {
        switched.push(wt.path);
        useWorktreeStore.setState(activeWorktreeFields(wt));
      },
    });
    setCenterApi({} as never, layoutKeyOf(localRef(MAIN)));
  });

  afterEach(() => {
    for (const cleanup of cleanups) cleanup();
    for (const worktree of [localRef(MAIN), localRef(OTHER), null])
      getWorktreeUI(worktree).getState().takePendingOpens();
    setCenterApi(null);
  });

  const pending = (worktree: string) =>
    getWorktreeUI(worktree === HOME_LAYOUT_KEY ? null : localRef(worktree)).getState().pendingOpens;

  test("a page for the worktree on screen opens right away", async () => {
    await openUrl(HERE, MAIN, { url: URL_TARGET });

    expect(created.map((detail) => detail.url)).toEqual([URL_TARGET]);
    expect(switched).toEqual([]);
  });

  test("a link naming no worktree opens in the worktree on screen", async () => {
    await openUrl(HERE, null, { url: URL_TARGET });

    expect(created.map((detail) => detail.url)).toEqual([URL_TARGET]);
    expect(switched).toEqual([]);
  });

  test("a link naming no worktree opens in Home when it is on screen", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    setCenterApi({} as never, HOME_LAYOUT_KEY);

    await openUrl(HERE, null, { url: URL_TARGET });

    expect(created.map((detail) => detail.url)).toEqual([URL_TARGET]);
    expect(switched).toEqual([]);
  });

  test("a link waits for Home's editor area to mount, as at a launch with the link", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    setCenterApi(null);

    await openUrl(HERE, null, { url: URL_TARGET });

    expect(created).toEqual([]);
    expect(switched).toEqual([]);
    expect(pending(HOME_LAYOUT_KEY)).toEqual([
      { kind: "url", panelId: expect.any(String), url: URL_TARGET },
    ]);
  });

  test("a file link in Home opens in the worktree holding it, switching there", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    setCenterApi({} as never, HOME_LAYOUT_KEY);

    await openPath(HERE, `${OTHER}/a.md`, { line: 3, column: 1 });

    expect(switched).toEqual([OTHER]);
    expect(pending(OTHER)).toEqual([
      { kind: "file", path: `${OTHER}/a.md`, location: { line: 3, column: 1 } },
    ]);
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
    expect(switched).toEqual([MAIN]);
    expect(useWorktreeStore.getState().activeWorktree).toEqual(worktreeRef(THERE, MAIN));
    expect(getWorktreeUI(worktreeRef(THERE, MAIN)).getState().takePendingOpens()).toEqual([
      { kind: "file", path: `${MAIN}/a.md` },
    ]);
  });

  test("a link between Home's plans opens in Home", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    useProjectStore.setState({ homeDraftsDir: "/state/detached/home" });
    setCenterApi({} as never, HOME_LAYOUT_KEY);

    await openPath(HERE, "/state/detached/home/Plan.md");

    expect(openedFiles).toEqual(["/state/detached/home/Plan.md"]);
    expect(switched).toEqual([]);
    useProjectStore.setState({ homeDraftsDir: null });
  });

  test("a link to Home's plans folder's path on another server does not open in Home", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    useProjectStore.setState({ homeDraftsDir: "/state/detached/home" });
    setCenterApi({} as never, HOME_LAYOUT_KEY);

    await openPath(THERE, "/state/detached/home/Plan.md");

    expect(openedFiles).toEqual([]);
    useProjectStore.setState({ homeDraftsDir: null });
  });

  test("a file link in Home to a file in no worktree opens nothing", async () => {
    useWorktreeStore.setState(activeWorktreeFields(null));
    setCenterApi({} as never, HOME_LAYOUT_KEY);

    await openPath(HERE, "/elsewhere/notes.md");

    expect(openedFiles).toEqual([]);
    expect(switched).toEqual([]);
    expect(pending(HOME_LAYOUT_KEY)).toEqual([]);
  });

  test("a page for another worktree waits for it and switches there", async () => {
    await openUrl(HERE, OTHER, { url: URL_TARGET });

    expect(created).toEqual([]);
    expect(switched).toEqual([OTHER]);
    expect(pending(OTHER)).toEqual([{ kind: "url", panelId: expect.any(String), url: URL_TARGET }]);
  });

  test("without focus a page for another worktree waits there, leaving the window alone", async () => {
    await openUrl(HERE, OTHER, { url: URL_TARGET, focus: false });

    expect(created).toEqual([]);
    expect(switched).toEqual([]);
    expect(pending(OTHER)).toEqual([
      { kind: "url", panelId: expect.any(String), url: URL_TARGET, focus: false },
    ]);
  });

  test("an open from the inbox is done with once its panel is placed, and opens once", async () => {
    const sent: unknown[] = [];
    const send = spyOn(wsClient, "send").mockImplementation((message) => sent.push(message));
    cleanups.push(() => send.mockRestore());
    const message = {
      type: "open_url" as const,
      wtPath: OTHER,
      data: { url: URL_TARGET, focus: false },
    };

    await openFromInbox(HERE, "in-1", message);
    // Sent again after a reconnect, before the user went to the worktree.
    await openFromInbox(HERE, "in-1", message);
    expect(pending(OTHER)).toHaveLength(1);
    expect(sent).toEqual([]);

    for (const open of getWorktreeUI(localRef(OTHER)).getState().takePendingOpens())
      dispatchPendingOpen(open);
    expect(created.map((detail) => detail.url)).toEqual([URL_TARGET]);
    const done = { type: "inbox_open_done", inboxId: "in-1" };
    expect(sent).toEqual([done]);

    // The server missed the answer: it gets it again, and no second panel opens.
    await openFromInbox(HERE, "in-1", message);
    expect(sent).toEqual([done, done]);
    expect(created).toHaveLength(1);
  });

  test("an open from the inbox another window placed is not placed here", async () => {
    const sent: unknown[] = [];
    const send = spyOn(wsClient, "send").mockImplementation((message) => sent.push(message));
    cleanups.push(() => send.mockRestore());
    const message = {
      type: "open_url" as const,
      wtPath: OTHER,
      data: { url: URL_TARGET, focus: false },
    };

    await openFromInbox(HERE, "in-2", message);
    dropInboxOpen(HERE, "in-2");
    for (const open of getWorktreeUI(localRef(OTHER)).getState().takePendingOpens())
      dispatchPendingOpen(open);
    expect(created).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("an inbox open is dropped only by its own server's placed notice, and answered to it", async () => {
    const sent: unknown[] = [];
    const send = spyOn(wsClient, "send").mockImplementation((message) => sent.push(message));
    cleanups.push(() => send.mockRestore());
    const message = {
      type: "open_url" as const,
      wtPath: OTHER,
      data: { url: URL_TARGET, focus: false },
    };

    await openFromInbox(HERE, "in-5", message);
    // Another server placed a request of the same id: not this one.
    dropInboxOpen(THERE, "in-5");
    for (const open of getWorktreeUI(localRef(OTHER)).getState().takePendingOpens())
      dispatchPendingOpen(open);

    expect(created.map((detail) => detail.url)).toEqual([URL_TARGET]);
    expect(sent).toEqual([{ type: "inbox_open_done", inboxId: "in-5" }]);
  });

  test("an open from the inbox placed elsewhere while on its way is neither placed nor answered", async () => {
    const sent: unknown[] = [];
    const send = spyOn(wsClient, "send").mockImplementation((message) => sent.push(message));
    cleanups.push(() => send.mockRestore());

    const opening = openFromInbox(HERE, "in-3", {
      type: "open_url",
      wtPath: MAIN,
      data: { url: URL_TARGET },
    });
    dropInboxOpen(HERE, "in-3");
    await opening;
    expect(created).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("an open from the inbox that fails here is left to the other windows", async () => {
    const sent: unknown[] = [];
    const send = spyOn(wsClient, "send").mockImplementation((message) => sent.push(message));
    cleanups.push(() => send.mockRestore());
    // In Home, a file outside every worktree has nowhere to open.
    useWorktreeStore.setState(activeWorktreeFields(null));

    await openFromInbox(HERE, "in-4", {
      type: "open_file",
      data: { filePath: "/elsewhere/notes.md" },
    });
    expect(openedFiles).toEqual([]);
    expect(sent).toEqual([]);
  });

  test("targets arriving during a switch keep their order in the new worktree", async () => {
    await openFile(HERE, { filePath: `${OTHER}/a.md` });
    await openUrl(HERE, OTHER, { url: URL_TARGET });
    await openFile(HERE, { filePath: `${OTHER}/b.md` });

    expect(switched).toEqual([OTHER]);
    expect(created).toEqual([]);
    expect(openedFiles).toEqual([]);
    expect(pending(OTHER)).toEqual([
      { kind: "file", path: `${OTHER}/a.md` },
      { kind: "url", panelId: expect.any(String), url: URL_TARGET },
      { kind: "file", path: `${OTHER}/b.md` },
    ]);
  });

  test("a file of another server is never opened in this server's worktree at its path", async () => {
    await openFile(THERE, { filePath: `${OTHER}/a.md` });
    await openFile(THERE, { filePath: `${MAIN}/a.md` });

    expect(switched).toEqual([]);
    expect(openedFiles).toEqual([]);
    expect(pending(OTHER)).toEqual([]);
    expect(pending(MAIN)).toEqual([]);
  });

  test("a named worktree overrides the one holding the file", async () => {
    await openFile(HERE, { filePath: `${MAIN}/a.md`, worktreePath: OTHER });

    expect(openedFiles).toEqual([]);
    expect(pending(OTHER)).toEqual([{ kind: "file", path: `${MAIN}/a.md` }]);
  });

  test("a file with no named worktree opens in the one holding it", async () => {
    await openFile(HERE, { filePath: `${MAIN}/a.md` });

    expect(openedFiles).toEqual([`${MAIN}/a.md`]);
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
    expect(openedFiles).toEqual([]);

    refresh.resolve();
    await Promise.all([first, second]);
    expect(pending(fresh)).toEqual([
      { kind: "url", panelId: expect.any(String), url: URL_TARGET, focus: false },
    ]);
    expect(openedFiles).toEqual([`${MAIN}/a.md`]);
    getWorktreeUI(localRef(fresh)).getState().takePendingOpens();
  });

  test("a failed worktree refresh still opens in the worktree the server named", async () => {
    const fresh = "/repo/.worktrees/fresh";
    useWorktreeStore.setState({
      refreshProjectWorktrees: async () => {
        throw new Error("git failed");
      },
    });

    await openUrl(HERE, fresh, { url: URL_TARGET, focus: false });

    expect(pending(fresh)).toEqual([
      { kind: "url", panelId: expect.any(String), url: URL_TARGET, focus: false },
    ]);
    getWorktreeUI(localRef(fresh)).getState().takePendingOpens();
  });
});

describe("links to a worktree or tab", () => {
  const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
  let toasts: string[];
  let switched: string[];
  let restore: Array<{ mockRestore: () => void }>;

  interface FakePanel {
    id: string;
    group: object;
    api: { setActive: () => void };
  }

  /** A layout of `groups` of tabs, the first tab active, as far as showing a tab reads it. */
  function layout(...groups: string[][]) {
    const panels: FakePanel[] = [];
    const center = {
      activePanel: undefined as FakePanel | undefined,
      getPanel: (id: string) => panels.find((panel) => panel.id === id),
    };
    for (const ids of groups) {
      const group = {};
      for (const id of ids) {
        const panel: FakePanel = {
          id,
          group,
          api: { setActive: () => void (center.activePanel = panel) },
        };
        panels.push(panel);
      }
    }
    center.activePanel = panels[0];
    return center;
  }

  beforeEach(() => {
    toasts = [];
    switched = [];
    restore = [
      spyOn(client, "findWorktree").mockImplementation(async (_server, id) => ({
        path: id === ID ? OTHER : null,
      })),
      spyOn(toast, "showToast").mockImplementation((message) => void toasts.push(message)),
    ];
    useProjectStore.setState({
      projects: [
        { server: HERE, path: MAIN, isBare: false, worktrees: [{ path: OTHER }] },
      ] as never,
    });
    useWorktreeStore.setState({
      byProject: {},
      ...activeWorktreeFields(localRef(MAIN)),
      switchWorktree: async (wt) => {
        switched.push(wt.path);
        useWorktreeStore.setState(activeWorktreeFields(wt));
      },
    });
    setCenterApi(layout(["home"]) as never, layoutKeyOf(localRef(MAIN)));
  });

  afterEach(() => {
    for (const spy of restore) spy.mockRestore();
    releasePanelFocus();
    getWorktreeUI(localRef(OTHER)).getState().takePendingOpens();
    setCenterApi(null);
  });

  test("a worktree is shown without focus", async () => {
    await showLinked({ worktreeId: ID, tabId: null });

    expect(switched).toEqual([OTHER]);
    expect(isPanelFocusHeld()).toBe(true);
  });

  test("a tab of another worktree waits for its editor area to mount", async () => {
    await showLinked({ worktreeId: ID, tabId: "terminal-1" });
    expect(switched).toEqual([OTHER]);

    const center = layout(["editor-1"], ["terminal-1"]);
    setCenterApi(center as never, layoutKeyOf(localRef(OTHER)));
    for (const open of getWorktreeUI(localRef(OTHER)).getState().takePendingOpens())
      dispatchPendingOpen(open);

    expect(center.activePanel?.id).toBe("terminal-1");
    expect(isPanelFocusHeld()).toBe(true);
    expect(toasts).toEqual([]);
  });

  test("a tab beside the page with the link leaves that page active", async () => {
    useWorktreeStore.setState(activeWorktreeFields(localRef(OTHER)));
    const center = layout(["browser-list"], ["terminal-1", "terminal-2"]);
    const shown = spyOn(center.getPanel("terminal-2")!.api, "setActive");
    setCenterApi(center as never, layoutKeyOf(localRef(OTHER)));

    await showLinked({ worktreeId: ID, tabId: "terminal-2" });

    expect(shown).toHaveBeenCalledTimes(1);
    expect(center.activePanel?.id).toBe("browser-list");
    expect(isPanelFocusHeld()).toBe(false);
    expect(switched).toEqual([]);
  });

  test("a tab that covers the page with the link gets no focus", async () => {
    useWorktreeStore.setState(activeWorktreeFields(localRef(OTHER)));
    const center = layout(["browser-list", "terminal-1"]);
    setCenterApi(center as never, layoutKeyOf(localRef(OTHER)));

    await showLinked({ worktreeId: ID, tabId: "terminal-1" });

    expect(center.activePanel?.id).toBe("terminal-1");
    expect(isPanelFocusHeld()).toBe(true);
  });

  test("a tab still waiting when the user leaves its worktree is forgotten", async () => {
    await showLinked({ worktreeId: ID, tabId: "terminal-1" });
    expect(getWorktreeUI(localRef(OTHER)).getState().pendingOpens).toHaveLength(1);
    useWorktreeStore.setState(activeWorktreeFields(localRef(MAIN)));

    expect(getWorktreeUI(localRef(OTHER)).getState().pendingOpens).toEqual([]);
  });

  test("a click while the layout mounts doesn't give the linked tab focus", async () => {
    await showLinked({ worktreeId: ID, tabId: "terminal-1" });
    window.dispatchEvent(new Event("pointerdown"));
    setCenterApi(layout(["terminal-1"]) as never, layoutKeyOf(localRef(OTHER)));
    for (const open of getWorktreeUI(localRef(OTHER)).getState().takePendingOpens())
      dispatchPendingOpen(open);

    expect(isPanelFocusHeld()).toBe(true);
  });

  test("a page opened with focus afterwards gets it", async () => {
    await showLinked({ worktreeId: ID, tabId: null });
    await openUrl(HERE, OTHER, { url: URL_TARGET, focus: false });
    expect(isPanelFocusHeld()).toBe(true);
    await openUrl(HERE, OTHER, { url: URL_TARGET });
    expect(isPanelFocusHeld()).toBe(false);
  });

  test("a tab that is gone still shows the worktree, with a notice", async () => {
    await showLinked({ worktreeId: ID, tabId: "gone" });
    setCenterApi(layout(["editor-1"]) as never, layoutKeyOf(localRef(OTHER)));
    for (const open of getWorktreeUI(localRef(OTHER)).getState().takePendingOpens())
      dispatchPendingOpen(open);

    expect(switched).toEqual([OTHER]);
    expect(toasts).toEqual(["That link's tab is no longer open."]);
  });

  test("an unknown worktree leaves the window where it is, with a notice", async () => {
    await showLinked({ worktreeId: "00000000-0000-0000-0000-000000000000", tabId: "terminal-1" });

    expect(switched).toEqual([]);
    expect(isPanelFocusHeld()).toBe(false);
    expect(toasts).toEqual(["That link's worktree isn't in Loxel. It may have been removed."]);
  });
});
