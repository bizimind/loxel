import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { DockviewApi } from "dockview-react";

import { localRef } from "@/api/local-server";
import { formatWorktreeRef } from "@/api/worktree-ref";
import { layoutKeyOf } from "@/store/active-worktree";
import { useAppPanelsStore } from "@/store/app-panels";
import { clearCenterApi, setCenterApi } from "@/store/tools-bar";
import { useUIStore } from "@/store/ui";
import { purgeWorktreeStores } from "@/store/worktree-store";
import { getCurrentWorktreeToolsBar } from "@/store/worktree-tools-bar";
import { activeWorktreeFields, useWorktreeStore } from "@/store/worktrees";

import {
  moveFocus,
  moveFocusedItem,
  registerWorktreeMover,
  toggleFocusedArea,
  trackFocusAreas,
} from "./focus-navigation";
import { resetPanelFocusRequest } from "./panel-focus";

const WT = localRef("/repo/wt");

/** Make an element with attributes, appended to `parent`. */
function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>,
  parent: HTMLElement,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, value);
  parent.append(element);
  return element;
}

/**
 * The window's areas, left to right: the worktree sidebar with the active worktree's entry, the
 * left tool bar (Project Files and Changes), the center with one panel, the right tool bar
 * (Comments), and the left zone's content for Changes.
 */
function renderWindow({ bars = true } = {}) {
  const worktrees = el("div", { "data-focus-area": "worktrees" }, document.body);
  const entry = el(
    "div",
    { "data-sidebar-entry": formatWorktreeRef(WT), tabindex: "0" },
    worktrees,
  );
  const leftBar = bars ? el("div", { "data-focus-area": "left-bar" }, document.body) : null;
  const projectFilesIcon = leftBar
    ? el(
        "button",
        { "data-toolbar-panel": "projectFiles", "data-toolbar-item": "projectFiles" },
        leftBar,
      )
    : null;
  if (leftBar)
    el("button", { "data-toolbar-panel": "changes", "data-toolbar-item": "changes" }, leftBar);
  const changesContent = el("div", { "data-zone-panel": "changes" }, document.body);
  const changesTree = el("button", {}, changesContent);
  // Nothing focusable: a press here leaves focus on the page.
  const changesHeader = el("div", {}, changesContent);
  const center = el("div", { "data-focus-area": "center" }, document.body);
  const panelContent = el("div", {}, center);
  const editor = el("textarea", {}, panelContent);
  const rightBar = bars ? el("div", { "data-focus-area": "right-bar" }, document.body) : null;
  const commentsIcon = rightBar
    ? el("button", { "data-toolbar-panel": "comments", "data-toolbar-item": "comments" }, rightBar)
    : null;
  // The app-wide buttons after the panel icons, as the bell and Settings are
  const bellButton = rightBar
    ? el("button", { "data-toolbar-item": "notifications" }, rightBar)
    : null;
  const settingsButton = rightBar
    ? el("button", { "data-toolbar-item": "settings" }, rightBar)
    : null;
  // The notification center's app panel content, as the app panel column renders it in panel mode
  const notificationsContent = el("div", { "data-app-panel": "notifications" }, document.body);
  const notificationsList = el("button", {}, notificationsContent);

  // The center: one group holding one panel.
  const group = {
    element: center,
    panels: [] as unknown[],
    activePanel: undefined as unknown,
    api: { isMaximized: () => false },
  };
  const panel = {
    id: "editor-1",
    group,
    api: { setActive: () => {} },
    view: { content: { element: panelContent } },
  };
  group.panels = [panel];
  group.activePanel = panel;
  const api = {
    groups: [group],
    activeGroup: group,
    activePanel: panel,
    hasMaximizedGroup: () => false,
  } as unknown as DockviewApi;
  setCenterApi(api, layoutKeyOf(WT));

  return {
    entry,
    projectFilesIcon,
    changesTree,
    changesHeader,
    editor,
    commentsIcon,
    bellButton,
    settingsButton,
    notificationsList,
    api,
  };
}

let untrack: () => void = () => {};
let api: DockviewApi | undefined;

beforeEach(() => {
  purgeWorktreeStores(WT);
  useWorktreeStore.setState(activeWorktreeFields(WT));
  getCurrentWorktreeToolsBar().setState({
    leftEntries: [{ panelId: "projectFiles" }, { panelId: "changes" }],
    bottomEntries: [],
    rightEntries: [{ panelId: "comments" }],
    activeLeftPanel: null,
    activeBottomPanel: null,
    activeRightPanel: null,
  });
  // The app-wide buttons, after the right zone's panels
  useAppPanelsStore.setState({
    sides: { left: [], right: ["notifications", "settings", "resourceMonitor"] },
  });
  // Run deferred focus (after React lays out a shown zone) at once.
  spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
    callback(0);
    return 0;
  });
  untrack = trackFocusAreas();
});

afterEach(() => {
  untrack();
  const centerApi = api;
  if (centerApi) clearCenterApi(centerApi);
  api = undefined;
  resetPanelFocusRequest();
  mock.restore();
  document.body.replaceChildren();
});

describe("moveFocus between areas", () => {
  test("left and right step through the sidebar, the tool bars and the center", () => {
    const w = renderWindow();
    api = w.api;
    w.editor.focus();

    moveFocus("left");
    expect(document.activeElement).toBe(w.projectFilesIcon);
    moveFocus("left");
    expect(document.activeElement).toBe(w.entry);
    moveFocus("right");
    expect(document.activeElement).toBe(w.projectFilesIcon);
    moveFocus("right");
    expect(document.activeElement).toBe(w.editor);
    moveFocus("right");
    expect(document.activeElement).toBe(w.commentsIcon);
  });

  test("a tool bar with no icons rendered is skipped, as on Home", () => {
    const w = renderWindow({ bars: false });
    api = w.api;
    w.entry.focus();

    moveFocus("right");

    expect(document.activeElement).toBe(w.editor);
  });

  test("focus on the page itself moves from the area it was last in", () => {
    const w = renderWindow();
    api = w.api;
    w.commentsIcon!.focus();
    w.commentsIcon!.blur();
    expect(document.activeElement).toBe(document.body);

    moveFocus("left");

    expect(document.activeElement).toBe(w.editor);
  });

  test("a press on nothing focusable moves from the area it landed in, not where focus was", () => {
    const w = renderWindow();
    api = w.api;
    w.commentsIcon!.focus();
    w.changesHeader.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    w.commentsIcon!.blur();
    expect(document.activeElement).toBe(document.body);

    // From the left zone's Changes panel, left is the worktree sidebar (from the right bar it
    // would be the center).
    moveFocus("left");

    expect(document.activeElement).toBe(w.entry);
  });

  test("focus in a browser page's webview marks the root until focus is back in the window", async () => {
    const w = renderWindow();
    api = w.api;
    const host = el("div", { "data-focus-area": "center" }, document.body);
    const webview = document.createElement("webview");
    webview.tabIndex = 0;
    host.append(webview);
    webview.focus();
    // Focus moving into a webview only blurs the window; the check runs a tick later.
    window.dispatchEvent(new Event("blur"));
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(document.documentElement.hasAttribute("data-page-focused")).toBe(true);

    w.editor.focus();
    expect(document.documentElement.hasAttribute("data-page-focused")).toBe(false);
  });

  test("up and down in a tool bar walk its other buttons too", () => {
    const w = renderWindow();
    api = w.api;
    w.commentsIcon!.focus();

    moveFocus("down");
    expect(document.activeElement).toBe(w.bellButton);
    moveFocus("down");
    expect(document.activeElement).toBe(w.settingsButton);
    moveFocus("up");
    expect(document.activeElement).toBe(w.bellButton);
  });

  test("up and down in a side tool bar go round past its ends", () => {
    const w = renderWindow();
    api = w.api;
    w.settingsButton!.focus();

    moveFocus("down");
    expect(document.activeElement).toBe(w.commentsIcon);
    moveFocus("up");
    expect(document.activeElement).toBe(w.settingsButton);
  });

  test("focus in a menu portalled to the page's end moves from the area that opened it", () => {
    const w = renderWindow();
    api = w.api;
    w.projectFilesIcon!.focus();
    const menuItem = el("button", { role: "menuitem" }, document.body);
    menuItem.focus();

    moveFocus("right");

    expect(document.activeElement).toBe(w.editor);
  });

  test("landing on an icon shows it as focused", () => {
    const w = renderWindow();
    api = w.api;
    w.editor.focus();
    const focus = spyOn(w.projectFilesIcon!, "focus");

    moveFocus("left");

    expect(focus).toHaveBeenCalledWith({ focusVisible: true });
  });

  test("entering a tool bar whose zone is open focuses the open panel's content", () => {
    const w = renderWindow();
    api = w.api;
    getCurrentWorktreeToolsBar().setState({ activeLeftPanel: "changes" });
    w.editor.focus();

    moveFocus("left");

    expect(document.activeElement).toBe(w.changesTree);
  });

  test("leaving an open panel's content for the center", () => {
    const w = renderWindow();
    api = w.api;
    getCurrentWorktreeToolsBar().setState({ activeLeftPanel: "changes" });
    w.changesTree.focus();

    moveFocus("right");

    expect(document.activeElement).toBe(w.editor);
  });
});

describe("moveFocusedItem (⌃⌘ arrows)", () => {
  test("moves a focused toolbar item to the other side, and up or down in its own", () => {
    const w = renderWindow();
    api = w.api;
    const ids = (zone: "leftEntries" | "rightEntries") => {
      const entries = getCurrentWorktreeToolsBar().getState()[zone];
      return entries.map((e) => e.panelId);
    };
    document.querySelector<HTMLElement>('[data-toolbar-item="changes"]')!.focus();

    expect(moveFocusedItem("up")).toBe(true);
    expect(ids("leftEntries")).toEqual(["changes", "projectFiles"]);

    expect(moveFocusedItem("right")).toBe(true);
    expect(ids("leftEntries")).toEqual(["projectFiles"]);
    // After the right zone's panels, before the app-wide buttons
    expect(ids("rightEntries")).toEqual(["comments", "changes"]);
  });

  test("moves an app-wide button for every worktree, not among the zone's panels", () => {
    const w = renderWindow();
    api = w.api;
    w.settingsButton!.focus();

    expect(moveFocusedItem("up")).toBe(true);
    expect(useAppPanelsStore.getState().sides.right).toEqual([
      "settings",
      "notifications",
      "resourceMonitor",
    ]);
    // Up again would cross into the zone's panels: it stays first among the buttons
    expect(moveFocusedItem("up")).toBe(true);
    expect(useAppPanelsStore.getState().sides.right[0]).toBe("settings");

    expect(moveFocusedItem("left")).toBe(true);
    expect(useAppPanelsStore.getState().sides).toEqual({
      left: ["settings"],
      right: ["notifications", "resourceMonitor"],
    });
    expect(
      getCurrentWorktreeToolsBar()
        .getState()
        .leftEntries.map((e) => e.panelId),
    ).toEqual(["projectFiles", "changes"]);
  });

  test("hands a focused worktree to the movers, and leaves the editor area's tabs to the action", () => {
    const w = renderWindow();
    api = w.api;
    const moves: string[] = [];
    const unregister = registerWorktreeMover((entryId, direction) => {
      moves.push(`${entryId} ${direction}`);
      return true;
    });
    try {
      w.entry.focus();
      expect(moveFocusedItem("down")).toBe(true);
      expect(moves).toEqual([`${formatWorktreeRef(WT)} down`]);

      w.editor.focus();
      expect(moveFocusedItem("left")).toBe(false);
    } finally {
      unregister();
    }
  });
});

describe("the notification center (an app panel)", () => {
  const panelMode = (open: "notifications" | null = null) =>
    useAppPanelsStore.setState((s) => ({ modes: { ...s.modes, notifications: "panel" }, open }));
  afterEach(() =>
    useAppPanelsStore.setState((s) => ({
      modes: { ...s.modes, notifications: "popover" },
      open: null,
    })),
  );

  test("⌃⇧Space toggles the popover in popover mode", () => {
    const w = renderWindow();
    api = w.api;
    const toggles = useUIStore.getState().notificationsPopoverToggles;
    w.bellButton!.focus();

    toggleFocusedArea();

    expect(useUIStore.getState().notificationsPopoverToggles).toBe(toggles + 1);
  });

  test("entering the right side with its panel open stays on it", () => {
    panelMode("notifications");
    const w = renderWindow();
    api = w.api;
    w.editor.focus();

    moveFocus("right");

    expect(useAppPanelsStore.getState().open).toBe("notifications");
    expect(document.activeElement).toBe(w.notificationsList);
  });

  test("entering the right side goes to the first item with an open panel, the zone's first", () => {
    panelMode("notifications");
    getCurrentWorktreeToolsBar().setState({ activeRightPanel: "comments" });
    const commentsContent = el("div", { "data-zone-panel": "comments" }, document.body);
    const commentsList = el("button", {}, commentsContent);
    const w = renderWindow();
    api = w.api;
    w.editor.focus();

    moveFocus("right");

    expect(document.activeElement).toBe(commentsList);
  });

  test("up and down from its panel's content step to the bar's other buttons", () => {
    panelMode("notifications");
    const w = renderWindow();
    api = w.api;
    w.notificationsList.focus();

    moveFocus("down");
    expect(document.activeElement).toBe(w.settingsButton);
    w.notificationsList.focus();
    moveFocus("up");
    expect(document.activeElement).toBe(w.commentsIcon);
  });

  test("⌃⇧Space opens and closes its panel in panel mode, like a side panel", () => {
    panelMode();
    const w = renderWindow();
    api = w.api;
    w.bellButton!.focus();

    toggleFocusedArea();
    expect(useAppPanelsStore.getState().open).toBe("notifications");

    w.notificationsList.focus();
    toggleFocusedArea();
    expect(useAppPanelsStore.getState().open).toBeNull();
    expect(document.activeElement).toBe(w.bellButton);
  });
});
