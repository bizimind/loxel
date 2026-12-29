import { beforeEach, describe, expect, test } from "bun:test";

import { applySharedAppPanels, useAppPanelsStore, validSharedAppPanels } from "./app-panels";

beforeEach(() => {
  useAppPanelsStore.setState({ order: ["resourceMonitor", "notifications", "settings"] });
});

const order = () => useAppPanelsStore.getState().order;

describe("moveItem", () => {
  test("moves a button before another, or last", () => {
    const { moveItem } = useAppPanelsStore.getState();
    moveItem("settings", "resourceMonitor");
    expect(order()).toEqual(["settings", "resourceMonitor", "notifications"]);

    moveItem("settings", null);
    expect(order()).toEqual(["resourceMonitor", "notifications", "settings"]);
  });

  test("before itself changes nothing", () => {
    useAppPanelsStore.getState().moveItem("notifications", "notifications");
    expect(order()).toEqual(["resourceMonitor", "notifications", "settings"]);
  });
});

describe("validSharedAppPanels (stored or synced data)", () => {
  test("keeps each known button once, in its place, and appends the missing ones", () => {
    const shared = validSharedAppPanels({ order: ["settings", "nope", "settings", 3] });
    expect(shared.order).toEqual(["settings", "resourceMonitor", "notifications"]);
  });

  test("an order saved before the sides were fixed (left and right sides) starts over", () => {
    const shared = validSharedAppPanels({
      sides: { left: ["settings"], right: ["notifications", "resourceMonitor"] },
    });
    expect(shared.order).toEqual(["resourceMonitor", "notifications", "settings"]);
  });
});

describe("applySharedAppPanels (another window's change)", () => {
  test("takes the modes, order and widths, and keeps this window's open panel", () => {
    useAppPanelsStore.setState({
      modes: { resourceMonitor: "popover", notifications: "panel", settings: "popover" },
      open: "notifications",
    });
    applySharedAppPanels({
      modes: { resourceMonitor: "panel", notifications: "panel", settings: "popover" },
      order: ["settings", "settings", "nope", "notifications"],
      resized: { settings: 600, notifications: -1 },
    });
    const s = useAppPanelsStore.getState();
    expect(s.modes.resourceMonitor).toBe("panel");
    // Checked like stored data: each button once, the missing ones last
    expect(s.order).toEqual(["settings", "notifications", "resourceMonitor"]);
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
