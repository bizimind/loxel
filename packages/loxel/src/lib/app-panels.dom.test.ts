import { afterEach, describe, expect, test } from "bun:test";

import { useAppPanelsStore } from "@/store/app-panels";
import { useResourceMonitorStore } from "@/store/resource-monitor";
import { useSettingsStore } from "@/store/settings-store";

import { openAppItem, switchAppPanelMode } from "./app-panels";

afterEach(() => {
  useAppPanelsStore.setState({
    modes: { resourceMonitor: "popover", notifications: "popover", settings: "popover" },
    open: null,
  });
  useSettingsStore.setState({ isOpen: false, activeSection: "general" });
  useResourceMonitorStore.setState({ isOpen: false });
});

describe("app panels", () => {
  test("open their dialog by default, and toggle in the column in their panel mode", () => {
    openAppItem("resourceMonitor");
    expect(useResourceMonitorStore.getState().isOpen).toBe(true);
    expect(useAppPanelsStore.getState().open).toBeNull();

    switchAppPanelMode("resourceMonitor", "panel");
    expect(useResourceMonitorStore.getState().isOpen).toBe(false);
    expect(useAppPanelsStore.getState().open).toBe("resourceMonitor");

    openAppItem("resourceMonitor");
    expect(useAppPanelsStore.getState().open).toBeNull();
  });

  test("show one at a time: opening another replaces the one shown", () => {
    useAppPanelsStore.setState((s) => ({
      modes: { ...s.modes, settings: "panel", resourceMonitor: "panel" },
    }));
    openAppItem("settings");
    openAppItem("resourceMonitor");
    expect(useAppPanelsStore.getState().open).toBe("resourceMonitor");
  });

  test("Settings opened at a section in its panel mode goes to the column, not the dialog", () => {
    useAppPanelsStore.setState((s) => ({ modes: { ...s.modes, settings: "panel" } }));
    useSettingsStore.getState().openSettings("keybindings");
    expect(useAppPanelsStore.getState().open).toBe("settings");
    expect(useSettingsStore.getState()).toMatchObject({
      isOpen: false,
      activeSection: "keybindings",
    });
  });

  test("switching back to the dialog closes the panel and opens the dialog", () => {
    useAppPanelsStore.setState((s) => ({
      modes: { ...s.modes, settings: "panel" },
      open: "settings",
    }));
    switchAppPanelMode("settings", "popover");
    expect(useAppPanelsStore.getState().open).toBeNull();
    expect(useSettingsStore.getState().isOpen).toBe(true);
  });
});
