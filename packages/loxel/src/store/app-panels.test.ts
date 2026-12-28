import { beforeEach, describe, expect, test } from "bun:test";

import { appItemSide, useAppPanelsStore } from "./app-panels";

beforeEach(() => {
  useAppPanelsStore.setState({
    sides: { left: [], right: ["resourceMonitor", "notifications", "settings"] },
  });
});

const sides = () => useAppPanelsStore.getState().sides;

describe("placeItem", () => {
  test("moves a button to the other side, before another there or last", () => {
    const { placeItem } = useAppPanelsStore.getState();
    placeItem("settings", "left", null);
    expect(sides()).toEqual({ left: ["settings"], right: ["resourceMonitor", "notifications"] });

    placeItem("notifications", "left", "settings");
    expect(sides()).toEqual({ left: ["notifications", "settings"], right: ["resourceMonitor"] });
    expect(appItemSide(useAppPanelsStore.getState(), "notifications")).toBe("left");
  });

  test("reorders within its side, and before itself changes nothing", () => {
    const { placeItem } = useAppPanelsStore.getState();
    placeItem("settings", "right", "resourceMonitor");
    expect(sides().right).toEqual(["settings", "resourceMonitor", "notifications"]);

    placeItem("settings", "right", "settings");
    expect(sides().right).toEqual(["settings", "resourceMonitor", "notifications"]);
  });
});
