import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import type { DockviewApi } from "dockview-react";

import { useKeybindingStore } from "@/store/keybindings/keybinding-store";
import { setCenterApi } from "@/store/tools-bar";
import { terminalRenderer } from "@/terminal-renderer/renderer-client";

import { adjacentTab, warmAdjacentTabs } from "./tab-cycling";

const warm = spyOn(terminalRenderer, "warm");

function showTabs(ids: string[], active: string): void {
  const panels = ids.map((id) => ({ id, api: { isActive: id === active } }));
  const api = { panels, hasMaximizedGroup: () => false };
  setCenterApi(api as unknown as DockviewApi, "test" as never);
}

beforeEach(() => {
  warm.mockReset();
  warm.mockImplementation(() => {});
  showTabs(["a", "b", "c", "d"], "a");
});
afterEach(() => {
  setCenterApi(null);
  useKeybindingStore.getState().resetAllOverrides();
});
const warmed = () => warm.mock.calls.map(([id]) => id).toSorted();

describe("going through tabs with the keyboard", () => {
  test("goes around at either end", () => {
    expect(adjacentTab("panel.next")?.id).toBe("b");
    expect(adjacentTab("panel.prev")?.id).toBe("d");
  });

  test("has the tabs next in line ready once the keys of a shortcut are held", () => {
    warmAdjacentTabs("Cmd");
    expect(warmed()).toEqual([]);
    warmAdjacentTabs("Cmd+Shift");
    expect(warmed()).toEqual(["b", "d"]);
  });

  test("follows the user's own shortcuts", () => {
    const { setOverride } = useKeybindingStore.getState();
    setOverride("panel.next", ["Alt+N" as never]);
    setOverride("panel.prev", []);
    warmAdjacentTabs("Cmd+Shift");
    expect(warmed()).toEqual([]);
    warmAdjacentTabs("Alt");
    expect(warmed()).toEqual(["b"]);
  });
});
