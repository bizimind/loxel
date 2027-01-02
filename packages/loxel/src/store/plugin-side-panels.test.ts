import { beforeEach, describe, expect, test } from "bun:test";

import { parseZoneState } from "@/components/zones/zone-persistence";
import { testPlugin } from "@/test/plugins";

import { appItemsNow, appPanelWidth, validSharedAppPanels } from "./app-panels";
import { isSidebarPanel, isToolbarAppItem, itemToolbar } from "./panel-config";
import { usePluginsStore } from "./plugins";
import {
  getActiveSidebarPanel,
  getToolbarItems,
  isSidebarPanelOpen,
  reorderToolbarItem,
  togglePanel,
} from "./tools-bar";
import { getCurrentWorktreeToolsBar } from "./worktree-tools-bar";

const KEY = "plugin:demo/main";
const OWN = ["projectFiles", "changes", "comments"] as const;

beforeEach(() => {
  usePluginsStore.setState({ on: true, plugins: [testPlugin({}, "left")] });
  getCurrentWorktreeToolsBar().setState({
    leftEntries: OWN.map((panelId) => ({ panelId })),
    activeLeftPanel: null,
  });
});

describe("a plugin's panel in the left zone", () => {
  test("joins the zone's panels at the end, and toggles like them", () => {
    expect(getToolbarItems("left")).toEqual([...OWN, KEY]);
    togglePanel(KEY);
    expect(isSidebarPanelOpen(KEY)).toBe(true);
    togglePanel(KEY);
    expect(getActiveSidebarPanel("left")).toBeNull();
  });

  test("keeps its button while its plugin is disabled", () => {
    usePluginsStore.setState({ plugins: [testPlugin({ status: "disabled" }, "left")] });
    expect(getToolbarItems("left")).toContain(KEY);
  });

  test("comes back in its place after plugins were off", () => {
    reorderToolbarItem(KEY, "changes");
    togglePanel(KEY);
    const order = ["projectFiles", KEY, "changes", "comments"] as const;
    expect(getToolbarItems("left")).toEqual([...order]);

    usePluginsStore.setState({ on: false });
    expect(getToolbarItems("left")).toEqual([...OWN]);
    expect(getActiveSidebarPanel("left")).toBeNull();
    // Moving another panel meanwhile doesn't lose it.
    reorderToolbarItem("comments", "projectFiles");

    usePluginsStore.setState({ on: true });
    expect(getToolbarItems("left")).toContain(KEY);
    expect(isSidebarPanelOpen(KEY)).toBe(true);
  });

  test("a stored zone keeps it while its plugin isn't there", () => {
    usePluginsStore.setState({ on: false, plugins: [] });
    const stored = {
      left: { entries: [KEY, "changes", "nonsense", "plugin:"], active: KEY, size: 300 },
      bottom: { entries: [], active: null, size: 300 },
    };
    expect(parseZoneState(stored)?.left).toMatchObject({
      entries: [KEY, "changes", "projectFiles", "comments"],
      active: KEY,
    });
  });
});

describe("a plugin's panel for the whole app", () => {
  beforeEach(() => usePluginsStore.setState({ plugins: [testPlugin({}, "right")] }));

  test("is an app-wide button, not a tool panel", () => {
    expect(isToolbarAppItem(KEY)).toBe(true);
    expect(isSidebarPanel(KEY)).toBe(false);
    expect(itemToolbar(KEY)).toBe("right");
  });

  test("keeps its saved place and width while its plugin isn't there", () => {
    const saved = { order: [KEY, "settings"], resized: { [KEY]: 420 } };
    usePluginsStore.setState({ plugins: [] });
    const shared = validSharedAppPanels(saved);
    expect(shared.order[0]).toBe(KEY);
    expect(appPanelWidth(shared, KEY)).toBe(420);
    expect(appItemsNow(shared.order, usePluginsStore.getState())).not.toContain(KEY);

    usePluginsStore.setState({ plugins: [testPlugin({}, "right")] });
    expect(appItemsNow(shared.order, usePluginsStore.getState())[0]).toBe(KEY);
  });
});
