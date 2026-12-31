import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render } from "@testing-library/react";

import { localRef } from "@/api/local-server";
import { useAppPanelsStore } from "@/store/app-panels";
import { purgeWorktreeStores } from "@/store/worktree-store";
import { getCurrentWorktreeToolsBar } from "@/store/worktree-tools-bar";
import { activeWorktreeFields, useWorktreeStore } from "@/store/worktrees";

import { BottomPanelChips } from "./BottomPanelChips";
import { ToolbarItem } from "./ToolbarItem";
import { ToolbarDropSlot, ToolbarZone } from "./ToolbarZone";

const WT = localRef("/repo/wt");

/** The drag data type of an item dragged in a side toolbar. */
const dragType = (toolbar: "left" | "right") => `application/x-loxel-toolbar-${toolbar}`;

/**
 * Fire a drag event carrying the item `id` dragged in `from`'s toolbar, at height `y` (the test
 * DOM's drag events carry no pointer position, so it is a mouse event with the drag's data).
 */
function drag(
  type: "dragover" | "drop",
  target: HTMLElement,
  from: "left" | "right",
  id: string,
  y: number,
): MouseEvent {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: [dragType(from)],
      getData: (format: string) => (format === dragType(from) ? id : ""),
      dropEffect: "none",
    },
  });
  fireEvent(target, event);
  return event;
}

const state = () => getCurrentWorktreeToolsBar().getState();
const order = () => useAppPanelsStore.getState().order;
const ids = (entries: { panelId: string }[]) => entries.map((e) => e.panelId);
const slot = (id: string) => document.querySelector<HTMLElement>(`[data-toolbar-slot="${id}"]`)!;
const toolbar = (name: "left" | "right") =>
  document.querySelector<HTMLElement>(`[data-toolbar="${name}"]`)!;

/** Lay a toolbar's slots out in a column, 36px apart from the top (happy-dom has no layout). */
function layOut(el: HTMLElement) {
  el.querySelectorAll<HTMLElement>("[data-toolbar-slot]").forEach((item, i) => {
    item.getBoundingClientRect = () => ({ top: i * 36, height: 32 }) as DOMRect;
  });
}

/** The toolbars as the window renders them: the left zone's panels, the app-wide buttons. */
function renderBars() {
  render(
    <>
      <ToolbarZone toolbar="left">
        {state().leftEntries.map((e) => (
          <ToolbarItem key={e.panelId} id={e.panelId} />
        ))}
        <ToolbarDropSlot />
      </ToolbarZone>
      <ToolbarZone toolbar="right">
        {order().map((id) => (
          <ToolbarItem key={id} id={id} />
        ))}
        <ToolbarDropSlot />
      </ToolbarZone>
      <BottomPanelChips />
    </>,
  );
  for (const name of ["left", "right"] as const) layOut(toolbar(name));
}

beforeEach(() => {
  purgeWorktreeStores(WT);
  useWorktreeStore.setState(activeWorktreeFields(WT));
  getCurrentWorktreeToolsBar().setState({
    leftEntries: [{ panelId: "projectFiles" }, { panelId: "changes" }, { panelId: "comments" }],
    bottomEntries: [{ panelId: "git" }, { panelId: "logs" }],
    activeLeftPanel: null,
    activeBottomPanel: null,
  });
  useAppPanelsStore.setState({ order: ["notifications", "settings", "resourceMonitor"] });
});

afterEach(() => {
  cleanup();
});

describe("ToolbarZone", () => {
  test("a dragged item over its toolbar marks the slot it would land before", () => {
    renderBars();
    // Above the middle of the second slot (changes, 36–68)
    const event = drag("dragover", toolbar("left"), "left", "comments", 40);

    expect(event.defaultPrevented).toBe(true);
    expect(toolbar("left").hasAttribute("data-drag-over")).toBe(true);
    expect(slot("changes").hasAttribute("data-drop-before")).toBe(true);
  });

  test("past the last slot, it would land at the end", () => {
    renderBars();
    drag("dragover", toolbar("right"), "right", "notifications", 200);

    expect(toolbar("right").hasAttribute("data-drop-end")).toBe(true);
  });

  test("a panel reorders within the left toolbar, in the shown worktree", () => {
    renderBars();
    drag("drop", toolbar("left"), "left", "comments", 5);

    expect(ids(state().leftEntries)).toEqual(["comments", "projectFiles", "changes"]);
  });

  test("a drop lands where the placeholder showed it, not where the drop measures again", () => {
    renderBars();
    fireEvent.dragStart(slot("comments"), {
      dataTransfer: { setData: () => {}, setDragImage: () => {}, effectAllowed: "" },
    });
    // The placeholder opens before changes; the drop itself comes at the very top
    drag("dragover", toolbar("left"), "left", "comments", 40);
    drag("drop", toolbar("left"), "left", "comments", 5);

    expect(ids(state().leftEntries)).toEqual(["projectFiles", "comments", "changes"]);
    expect(toolbar("left").hasAttribute("data-reordering")).toBe(false);
  });

  test("an app-wide button reorders within the right toolbar, for every worktree", () => {
    renderBars();
    expect(slot("settings").getAttribute("draggable")).toBe("true");
    drag("drop", toolbar("right"), "right", "resourceMonitor", 5);

    expect(order()).toEqual(["resourceMonitor", "notifications", "settings"]);
  });

  test("a panel dragged over the right toolbar is not taken, and doesn't mark it", () => {
    renderBars();
    const over = drag("dragover", toolbar("right"), "left", "changes", 40);
    expect(over.defaultPrevented).toBe(false);
    expect(toolbar("right").hasAttribute("data-drag-over")).toBe(false);
    expect(document.querySelector("[data-drop-before]")).toBeNull();

    drag("drop", toolbar("right"), "left", "changes", 40);
    expect(ids(state().leftEntries)).toEqual(["projectFiles", "changes", "comments"]);
    expect(order()).toEqual(["notifications", "settings", "resourceMonitor"]);
  });

  test("an app-wide button dragged over the left toolbar is not taken", () => {
    renderBars();
    const over = drag("dragover", toolbar("left"), "right", "settings", 5);
    expect(over.defaultPrevented).toBe(false);

    drag("drop", toolbar("left"), "right", "settings", 5);
    expect(ids(state().leftEntries)).toEqual(["projectFiles", "changes", "comments"]);
    expect(order()).toEqual(["notifications", "settings", "resourceMonitor"]);
  });

  describe("a drag marks only the dragged item's own toolbar as the drop area", () => {
    const dataTransfer = { setData: () => {}, setDragImage: () => {}, effectAllowed: "" };

    test("an app-wide button's drag marks the right toolbar, not the notch", () => {
      renderBars();
      fireEvent.dragStart(slot("settings"), { dataTransfer });

      expect(toolbar("right").hasAttribute("data-reordering")).toBe(true);
      expect(toolbar("left").hasAttribute("data-reordering")).toBe(false);

      fireEvent(window, new Event("dragend"));
      expect(toolbar("right").hasAttribute("data-reordering")).toBe(false);
    });

    test("a notch panel's drag marks the notch, not the right toolbar", () => {
      renderBars();
      const toggle = document.querySelector<HTMLElement>('[data-toolbar-panel="changes"]')!;
      fireEvent.dragStart(toggle, { dataTransfer });

      expect(toolbar("left").hasAttribute("data-reordering")).toBe(true);
      expect(toolbar("right").hasAttribute("data-reordering")).toBe(false);

      fireEvent(window, new Event("dragend"));
      expect(toolbar("left").hasAttribute("data-reordering")).toBe(false);
    });
  });

  test("the arrows walk the right toolbar's buttons, as they do the left's", () => {
    renderBars();
    toolbar("right").dataset["focusArea"] = "right-bar";
    const [first, second] = toolbar("right").querySelectorAll<HTMLElement>("button");
    first!.focus();
    fireEvent.keyDown(first!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second!);
  });

  test("the bottom panels' chips can't be dragged", () => {
    renderBars();
    expect(document.querySelector('[data-toolbar-panel="git"]')?.getAttribute("draggable")).toBe(
      "false",
    );
  });
});
