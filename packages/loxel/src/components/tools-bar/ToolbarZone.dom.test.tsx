import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render } from "@testing-library/react";

import { localRef } from "@/api/local-server";
import { useAppPanelsStore } from "@/store/app-panels";
import { purgeWorktreeStores } from "@/store/worktree-store";
import { getCurrentWorktreeToolsBar } from "@/store/worktree-tools-bar";
import { activeWorktreeFields, useWorktreeStore } from "@/store/worktrees";

import { ToolbarItem } from "./ToolbarItem";
import { ToolbarDropSlot, ToolbarZone } from "./ToolbarZone";
import { ToolsBarIcon } from "./ToolsBarIcon";

const WT = localRef("/repo/wt");

/**
 * Fire a drag event carrying the toolbar item `id` at height `y` (the test DOM's drag events carry
 * no pointer position, so it is a mouse event with the drag's data).
 */
function drag(type: "dragover" | "drop", target: HTMLElement, id: string, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: ["application/x-loxel-panel"],
      getData: (format: string) => (format === "application/x-loxel-panel" ? id : ""),
      dropEffect: "none",
    },
  });
  fireEvent(target, event);
}

const state = () => getCurrentWorktreeToolsBar().getState();
const sides = () => useAppPanelsStore.getState().sides;
const ids = (entries: { panelId: string }[]) => entries.map((e) => e.panelId);
const slot = (id: string) => document.querySelector<HTMLElement>(`[data-toolbar-slot="${id}"]`)!;
const zone = (name: "left" | "right" | "bottom") =>
  document.querySelector<HTMLElement>(`[data-testid="${name}"]`)!;

/** Lay a toolbar's slots out in a column, 36px apart from the top (happy-dom has no layout). */
function layOut(toolbar: HTMLElement) {
  toolbar.querySelectorAll<HTMLElement>("[data-toolbar-slot]").forEach((el, i) => {
    el.getBoundingClientRect = () => ({ top: i * 36, height: 32 }) as DOMRect;
  });
}

/** The side toolbars as the window renders them: a zone's panels, then the app buttons on its side. */
function renderBars() {
  const { leftEntries, rightEntries } = state();
  const { left, right } = sides();
  render(
    <>
      <ToolbarZone zone="left" data-testid="left">
        {leftEntries.map((e) => (
          <ToolbarItem key={e.panelId} id={e.panelId} zone="left" />
        ))}
        {left.map((id) => (
          <ToolbarItem key={id} id={id} zone="left" />
        ))}
        <ToolbarDropSlot />
      </ToolbarZone>
      <ToolbarZone zone="right" data-testid="right">
        {rightEntries.map((e) => (
          <ToolbarItem key={e.panelId} id={e.panelId} zone="right" />
        ))}
        {right.map((id) => (
          <ToolbarItem key={id} id={id} zone="right" />
        ))}
        <ToolbarDropSlot />
      </ToolbarZone>
      <ToolbarZone zone="bottom" data-testid="bottom">
        <ToolsBarIcon panelId="git" labeled />
        <ToolsBarIcon panelId="logs" labeled />
      </ToolbarZone>
    </>,
  );
  for (const name of ["left", "right"] as const) layOut(zone(name));
}

beforeEach(() => {
  purgeWorktreeStores(WT);
  useWorktreeStore.setState(activeWorktreeFields(WT));
  getCurrentWorktreeToolsBar().setState({
    leftEntries: [{ panelId: "projectFiles" }, { panelId: "changes" }],
    bottomEntries: [{ panelId: "git" }, { panelId: "logs" }],
    rightEntries: [{ panelId: "comments" }],
    activeLeftPanel: null,
    activeBottomPanel: null,
    activeRightPanel: null,
  });
  useAppPanelsStore.setState({
    sides: { left: [], right: ["notifications", "settings", "resourceMonitor"] },
  });
});

afterEach(() => {
  cleanup();
});

describe("ToolbarZone", () => {
  test("a dragged item over a toolbar marks the slot it would land before", () => {
    renderBars();
    // Above the middle of the second slot (notifications, 36–68)
    drag("dragover", zone("right"), "changes", 40);

    expect(zone("right").hasAttribute("data-drag-over")).toBe(true);
    expect(slot("notifications").hasAttribute("data-drop-before")).toBe(true);
  });

  test("past the last slot, it would land at the end", () => {
    renderBars();
    drag("dragover", zone("right"), "changes", 200);

    expect(zone("right").hasAttribute("data-drop-end")).toBe(true);
  });

  test("a panel dropped on the other side lands where the pointer is", () => {
    renderBars();
    drag("drop", zone("right"), "changes", 40);

    // Above the notifications button: last among the panels, which come before the app's buttons
    expect(ids(state().leftEntries)).toEqual(["projectFiles"]);
    expect(ids(state().rightEntries)).toEqual(["comments", "changes"]);
  });

  test("an item reorders within its own side", () => {
    renderBars();
    drag("drop", zone("left"), "changes", 5);

    expect(ids(state().leftEntries)).toEqual(["changes", "projectFiles"]);
  });

  test("the app-wide buttons are items too: settings moves to the left, for every worktree", () => {
    renderBars();
    expect(slot("settings").getAttribute("draggable")).toBe("true");
    drag("drop", zone("left"), "settings", 200);

    expect(sides()).toEqual({ left: ["settings"], right: ["notifications", "resourceMonitor"] });
    expect(ids(state().leftEntries)).toEqual(["projectFiles", "changes"]);
    expect(ids(state().rightEntries)).toEqual(["comments"]);
  });

  test("a button dropped above a panel goes first among the buttons", () => {
    renderBars();
    drag("drop", zone("right"), "resourceMonitor", 5);

    expect(sides().right).toEqual(["resourceMonitor", "notifications", "settings"]);
    expect(ids(state().rightEntries)).toEqual(["comments"]);
  });

  test("the bottom panels can't be dragged, and the bottom zone takes no drop", () => {
    renderBars();
    expect(document.querySelector('[data-toolbar-panel="git"]')?.getAttribute("draggable")).toBe(
      "false",
    );

    drag("drop", zone("bottom"), "changes", 0);

    expect(ids(state().bottomEntries)).toEqual(["git", "logs"]);
    expect(ids(state().leftEntries)).toEqual(["projectFiles", "changes"]);
  });
});
