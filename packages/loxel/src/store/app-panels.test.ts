import { beforeEach, describe, expect, test } from "bun:test";

import { appItemSide, applySharedAppPanels, useAppPanelsStore } from "./app-panels";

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

describe("applySharedAppPanels (another window's change)", () => {
  test("takes the modes, placement and widths, and keeps this window's open panel", () => {
    useAppPanelsStore.setState({
      modes: { resourceMonitor: "popover", notifications: "panel", settings: "popover" },
      open: "notifications",
    });
    applySharedAppPanels({
      modes: { resourceMonitor: "panel", notifications: "panel", settings: "popover" },
      sides: { left: ["settings", "settings", "nope"], right: ["notifications"] },
      resized: { settings: 600, notifications: -1 },
    });
    const s = useAppPanelsStore.getState();
    expect(s.modes.resourceMonitor).toBe("panel");
    // Checked like stored data: each button once, the missing ones back on the right
    expect(s.sides).toEqual({ left: ["settings"], right: ["notifications", "resourceMonitor"] });
    expect(s.resized).toEqual({ settings: 600 });
    expect(s.open).toBe("notifications");
  });

  test("closes the column when the panel it shows no longer opens as a panel", () => {
    useAppPanelsStore.setState({
      modes: { resourceMonitor: "popover", notifications: "panel", settings: "popover" },
      open: "notifications",
    });
    applySharedAppPanels({ modes: { notifications: "popover" } });
    expect(useAppPanelsStore.getState().open).toBeNull();
  });
});

test("the open panel is kept in the window's session, not in what windows share", () => {
  const openKey = () => Object.keys(sessionStorage).find((k) => k.endsWith("-appPanelOpen"));
  useAppPanelsStore.setState({ open: "settings" });
  expect(sessionStorage.getItem(openKey() ?? "")).toBe("settings");
  useAppPanelsStore.setState({ open: null });
  expect(openKey()).toBeUndefined();
});
