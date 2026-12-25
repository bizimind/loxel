import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { cleanup, renderHook } from "@testing-library/react";
import type { DockviewApi } from "dockview-react";

import { localRef } from "@/api/local-server";
import { type WorktreeRef, formatWorktreeRef } from "@/api/worktree-ref";
import { stubElectronAPI } from "@/test/electron-api-stub";

// The editors' module-level caches pull in Milkdown and Excalidraw.
mock.module("@/components/editor/MarkdownEditor", () => ({
  renameEditorCacheKey: () => {},
  setEditorContent: () => {},
}));
mock.module("@/components/excalidraw-editor/ExcalidrawEditor", () => ({
  renameDrawingCacheKey: () => {},
}));

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const HERE = localRef("/repo/here");
const THERE = localRef("/repo/there");
/** The worktree `ID` names. */
let linked: WorktreeRef;
/** How often the server was asked for one. */
let lookups = 0;
const actualClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...actualClient,
  findWorktree: async (_server: string, id: string) => {
    lookups++;
    return { path: id === ID ? linked.path : null };
  },
}));
const actualProjects = await import("@/store/projects");
mock.module("@/store/projects", () => ({ ...actualProjects, whenProjectsLoaded: async () => {} }));
let toasts: string[] = [];
const actualToast = await import("@/components/ui/toast");
mock.module("@/components/ui/toast", () => ({
  ...actualToast,
  showToast: (message: string) => void toasts.push(message),
}));

const { createDockview } = await import("dockview-react");
const { layoutKeyOf } = await import("@/store/active-worktree");
const { setCenterApi } = await import("@/store/tools-bar");
const { getWorktreeUI } = await import("@/store/worktree-ui");
const { activeWorktreeFields, useWorktreeStore } = await import("@/store/worktrees");
const { holdPanelFocus, isPanelFocusHeld, releasePanelFocus } = await import("./focus-hold");
const { showLinked, useLoxelLinks } = await import("./loxel-link-navigation");

let layouts: DockviewApi[] = [];

/** A layout of `groups` side by side, the first tab of the first one active. */
function layoutOf(...groups: string[][]): DockviewApi {
  const element = document.createElement("div");
  const dv = createDockview(element, {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  dv.layout(1000, 600);
  for (const ids of groups) {
    for (const [index, id] of ids.entries()) {
      dv.addPanel({
        id,
        component: "terminal",
        ...(index === 0 && dv.panels.length > 0 ? { position: { direction: "right" } } : {}),
      });
    }
  }
  dv.getPanel(groups[0]![0]!)!.api.setActive();
  layouts.push(dv);
  return dv;
}

const activeWorktree = () => useWorktreeStore.getState().activeWorktree;
const show = (worktree: WorktreeRef) => useWorktreeStore.setState(activeWorktreeFields(worktree));

/** `HERE`'s layout, the one made last. */
const here = () => layouts.at(-1)!;
/** What a switch to `THERE` mounts, `beforeMount` having run. */
let there: DockviewApi;
let beforeMount: () => void;

beforeEach(() => {
  toasts = [];
  linked = THERE;
  there = layoutOf(["editor-1"], ["terminal-1"]);
  beforeMount = () => {};
  show(HERE);
  setCenterApi(layoutOf(["browser-list", "terminal-over"], ["terminal-beside"]), layoutKeyOf(HERE));
  useWorktreeStore.setState({
    switchWorktree: async (worktree) => {
      show(worktree);
      // The layout mounts some time after the switch.
      setTimeout(() => {
        beforeMount();
        const active = activeWorktree();
        if (active) setCenterApi(active.path === THERE.path ? there : here(), layoutKeyOf(active));
      }, 0);
    },
  });
});

afterEach(() => {
  setCenterApi(null);
  releasePanelFocus();
  getWorktreeUI(THERE).getState().takePendingOpens();
  for (const dv of layouts) dv.dispose();
  layouts = [];
});

describe("a link to another worktree", () => {
  test("shows the worktree", async () => {
    await showLinked({ worktreeId: ID, tabId: null });
    expect(activeWorktree()).toEqual(THERE);
  });

  test("asks the server only for a worktree the window doesn't list", async () => {
    lookups = 0;
    await showLinked({ worktreeId: ID, tabId: null });
    expect(lookups).toBe(1);

    const project = localRef("/repo");
    const worktrees = [{ path: THERE.path, wtId: ID }];
    useWorktreeStore.setState({
      byProject: { [formatWorktreeRef(project)]: { worktrees } } as never,
    });
    try {
      show(HERE);
      await showLinked({ worktreeId: ID, tabId: null });
      expect(activeWorktree()).toEqual(THERE);
      expect(lookups).toBe(1);
    } finally {
      useWorktreeStore.setState({ byProject: {} });
    }
  });

  test("shows its tab once the layout is on screen, with the keyboard", async () => {
    holdPanelFocus();
    await showLinked({ worktreeId: ID, tabId: "terminal-1" });
    expect(there.activePanel?.id).toBe("terminal-1");
    expect(isPanelFocusHeld()).toBe(false);
    expect(toasts).toEqual([]);
  });

  test("changes no tab when the user goes elsewhere meanwhile", async () => {
    beforeMount = () => show(HERE);
    await showLinked({ worktreeId: ID, tabId: "terminal-1" });
    expect(there.activePanel?.id).toBe("editor-1");
    expect(toasts).toEqual([]);
  });

  test("whose tab is gone still shows the worktree, with a notice", async () => {
    await showLinked({ worktreeId: ID, tabId: "gone" });
    expect(activeWorktree()).toEqual(THERE);
    expect(there.activePanel?.id).toBe("editor-1");
    expect(toasts).toEqual(["That link's tab is no longer open."]);
  });

  test("that isn't in Loxel leaves the window where it is, with a notice", async () => {
    await showLinked({ worktreeId: "00000000-0000-0000-0000-000000000000", tabId: "terminal-1" });
    expect(activeWorktree()).toEqual(HERE);
    expect(toasts).toEqual(["That link's worktree isn't in Loxel. It may have been removed."]);
  });
});

test("a link to a tab beside the page with the link goes to that tab", async () => {
  linked = HERE;
  await showLinked({ worktreeId: ID, tabId: "terminal-beside" });
  expect(here().activePanel?.id).toBe("terminal-beside");
});

describe("a link from another app", () => {
  test("shows the worktree without giving it the keyboard", async () => {
    await showLinked({ worktreeId: ID, tabId: null }, "os");
    expect(activeWorktree()).toEqual(THERE);
    expect(isPanelFocusHeld()).toBe(true);
  });

  test("shows its tab without the keyboard, even after a click while the layout mounts", async () => {
    beforeMount = () => window.dispatchEvent(new Event("pointerdown"));
    await showLinked({ worktreeId: ID, tabId: "terminal-1" }, "os");
    expect(there.activePanel?.id).toBe("terminal-1");
    expect(isPanelFocusHeld()).toBe(true);
  });

  test("takes the keyboard at once, even when it is no link", () => {
    let receive = (_link: unknown) => {};
    window.electronAPI = stubElectronAPI({
      onOSLoxelLink: (callback) => {
        receive = callback;
        return () => {};
      },
    });
    renderHook(() => useLoxelLinks());
    for (const link of [null, { worktreeId: crypto.randomUUID(), tabId: null }]) {
      releasePanelFocus();
      receive(link);
      expect(isPanelFocusHeld()).toBe(true);
    }
    cleanup();
    delete window.electronAPI;
  });
});
