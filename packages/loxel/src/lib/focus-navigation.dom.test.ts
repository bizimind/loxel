import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { DockviewApi } from "dockview-react";

import { localRef } from "@/api/local-server";
import { formatWorktreeRef } from "@/api/worktree-ref";
import { layoutKeyOf } from "@/store/active-worktree";
import { clearCenterApi, setCenterApi } from "@/store/tools-bar";
import { purgeWorktreeStores } from "@/store/worktree-store";
import { getCurrentWorktreeToolsBar } from "@/store/worktree-tools-bar";
import { activeWorktreeFields, useWorktreeStore } from "@/store/worktrees";

import { moveFocus, trackFocusAreas } from "./focus-navigation";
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
    ? el("button", { "data-toolbar-panel": "projectFiles" }, leftBar)
    : null;
  if (leftBar) el("button", { "data-toolbar-panel": "changes" }, leftBar);
  const changesContent = el("div", { "data-zone-panel": "changes" }, document.body);
  const changesTree = el("button", {}, changesContent);
  // Nothing focusable: a press here leaves focus on the page.
  const changesHeader = el("div", {}, changesContent);
  const center = el("div", { "data-focus-area": "center" }, document.body);
  const panelContent = el("div", {}, center);
  const editor = el("textarea", {}, panelContent);
  const rightBar = bars ? el("div", { "data-focus-area": "right-bar" }, document.body) : null;
  const commentsIcon = rightBar
    ? el("button", { "data-toolbar-panel": "comments" }, rightBar)
    : null;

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

  return { entry, projectFilesIcon, changesTree, changesHeader, editor, commentsIcon, api };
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
  test("up and down in a side tool bar go round past its ends", () => {
    const w = renderWindow();
    api = w.api;
    w.projectFilesIcon!.focus();

    moveFocus("up");
    expect(document.activeElement?.getAttribute("data-toolbar-panel")).toBe("changes");
    moveFocus("down");
    expect(document.activeElement).toBe(w.projectFilesIcon);
  });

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
