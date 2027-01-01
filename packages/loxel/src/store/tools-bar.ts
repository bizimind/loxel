import type { DockviewApi } from "dockview-react";
import { useMemo } from "react";

import { type PluginsState, isPluginPanelKey } from "@/plugins/plugin-state";

import type { LayoutKey } from "./active-worktree";
import { appItemsNow, useAppPanelsStore } from "./app-panels";
import { usePanelBadgeStore } from "./panel-badges";
import type { PanelId, SideToolbar, SidebarZone, ToolbarItemId } from "./panel-config";
import {
  getSidebarPanelDef,
  isSidebarPanel,
  isToolbarAppItem,
  itemToolbar,
  pluginPanelsIn,
} from "./panel-config";
import { usePluginsStore } from "./plugins";
import {
  type ToolsBarEntry,
  getCurrentWorktreeToolsBar,
  useWorktreeToolsBar,
} from "./worktree-tools-bar";

/** Maps zone -> the state key for its active panel. */
export const ACTIVE_PANEL_KEY = { left: "activeLeftPanel", bottom: "activeBottomPanel" } as const;

/** Maps zone -> the state key for its entries array. */
export const ENTRIES_KEY = { left: "leftEntries", bottom: "bottomEntries" } as const;

/**
 * The panels a zone has now, in order: of those stored, the ones that exist, then the plugins' that
 * are not stored yet. A removed plugin's stay stored, so they come back in their place.
 */
function panelsNow(
  zone: SidebarZone,
  entries: readonly ToolsBarEntry[],
  plugins: PluginsState,
): PanelId[] {
  const added = pluginPanelsIn(zone, plugins);
  const isHere = (id: PanelId) => (isPluginPanelKey(id) ? added.includes(id) : true);
  return [...new Set([...entries.map((entry) => entry.panelId).filter(isHere), ...added])];
}

/** The panels of the shown worktree's zone, in order. */
export function useZonePanels(zone: SidebarZone): PanelId[] {
  const entries = useWorktreeToolsBar((s) => s[ENTRIES_KEY[zone]]);
  const plugins = usePluginsStore();
  return useMemo(() => panelsNow(zone, entries, plugins), [zone, entries, plugins]);
}

/** The open panel of the shown worktree's zone. Null also when its plugin is gone. */
export function useActiveZonePanel(zone: SidebarZone): PanelId | null {
  const active = useWorktreeToolsBar((s) => s[ACTIVE_PANEL_KEY[zone]]);
  return useZonePanels(zone).find((id) => id === active) ?? null;
}

/** Whether a tool panel is shown: the open panel of its zone. */
export function useSidebarPanelShown(panelId: PanelId): boolean {
  const key = ACTIVE_PANEL_KEY[getSidebarPanelDef(panelId).zone];
  return useWorktreeToolsBar((s) => s[key] === panelId);
}

/**
 * A side toolbar's items in order: the left one's panels in the shown worktree, the right one's
 * app-wide buttons (the same in every worktree).
 */
export function getToolbarItems(toolbar: SideToolbar): ToolbarItemId[] {
  const plugins = usePluginsStore.getState();
  if (toolbar === "right") return appItemsNow(useAppPanelsStore.getState().order, plugins);
  return panelsNow("left", getCurrentWorktreeToolsBar().getState().leftEntries, plugins);
}

/** The visible panel of a sidebar zone, or null when the zone is collapsed. */
export function getActiveSidebarPanel(zone: SidebarZone): PanelId | null {
  const active = getCurrentWorktreeToolsBar().getState()[ACTIVE_PANEL_KEY[zone]];
  return active !== null && isSidebarPanel(active) ? active : null;
}

/** Whether a tool panel is the open panel of its zone. */
export function isSidebarPanelOpen(panelId: PanelId): boolean {
  return getActiveSidebarPanel(getSidebarPanelDef(panelId).zone) === panelId;
}

/** Module-level reference to the center (editor/terminal) dockview API. */
let centerApi: DockviewApi | null = null;
/**
 * The layout key the center API was mounted for: a worktree's `LayoutKey`, or `HOME_LAYOUT_KEY`. A worktree
 * switch remounts the center.
 */
let centerApiLayoutKey: LayoutKey | null = null;
const centerApiListeners = new Set<(api: DockviewApi | null) => void>();

/** On the element holding a tool panel's content in its zone (ZoneLayout); the value is its id. */
export const ZONE_PANEL_ATTR = "data-zone-panel";

/** The content element of a tool panel, or null if its zone doesn't render it. */
export function getSidebarPanelElement(panelId: PanelId): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${ZONE_PANEL_ATTR}="${CSS.escape(panelId)}"]`);
}

/**
 * Set the center dockview API reference and the key of the layout it shows (a worktree's, or
 * Home's). Called from the center layout.
 */
export function setCenterApi(api: DockviewApi, layoutKey: LayoutKey): void;
export function setCenterApi(api: null): void;
export function setCenterApi(api: DockviewApi | null, layoutKey: LayoutKey | null = null): void {
  centerApi = api;
  centerApiLayoutKey = api ? layoutKey : null;
  for (const listener of centerApiListeners) {
    listener(api);
  }
}

/** Unregister `api` as the center API, unless another layout's has replaced it already. */
export function clearCenterApi(api: DockviewApi): void {
  if (centerApi === api) setCenterApi(null);
}

/** Get the center dockview API (for panel creation, action handling, etc.). */
export function getCenterApi(): DockviewApi | null {
  return centerApi;
}

/**
 * The layout key (a worktree's, or `HOME_LAYOUT_KEY`) the current center API belongs to. Right
 * after a worktree switch the outgoing center stays registered until it unmounts, so it still
 * reports the previous worktree.
 */
export function getCenterApiLayoutKey(): LayoutKey | null {
  return centerApiLayoutKey;
}

export function subscribeCenterApi(listener: (api: DockviewApi | null) => void): () => void {
  centerApiListeners.add(listener);
  return () => centerApiListeners.delete(listener);
}

/**
 * Toggle a sidebar panel open/closed: the zone shows its active panel, and is collapsed with none
 * (ZoneLayout renders from this store).
 */
export function togglePanel(panelId: PanelId): void {
  const scoped = getCurrentWorktreeToolsBar();
  const { zone } = getSidebarPanelDef(panelId);
  const key = ACTIVE_PANEL_KEY[zone];
  const nowActive = scoped.getState()[key] !== panelId;
  const entries = scoped.getState()[ENTRIES_KEY[zone]];
  // A plugin's panel is stored once it is used. The open panel must be among the zone's.
  const isStored = entries.some((entry) => entry.panelId === panelId);
  scoped.setState({
    [key]: nowActive ? panelId : null,
    ...(isStored ? {} : { [ENTRIES_KEY[zone]]: [...entries, { panelId }] }),
  });

  if (nowActive) {
    const badges = usePanelBadgeStore.getState();
    if (panelId === "logs") {
      badges.markLogsSeenOnActivation();
    } else {
      badges.clear(panelId);
    }
  }
}

/** Panels to open once the zones of the worktree being switched to are loaded. */
let panelsToShowAfterRestore: PanelId[] = [];

/**
 * Open a sidebar panel once the next worktree's zones are loaded. Use right after switching
 * worktrees: until then its saved zones may not have been read yet, and would replace the change.
 */
export function showPanelAfterLayoutRestore(panelId: PanelId): void {
  panelsToShowAfterRestore.push(panelId);
}

/** Open the panels queued by {@link showPanelAfterLayoutRestore}. Called once the zones load. */
export function showPanelsQueuedForRestore(): void {
  const panelIds = panelsToShowAfterRestore;
  panelsToShowAfterRestore = [];
  for (const panelId of panelIds) showPanel(panelId);
}

/** Open a sidebar panel if it is not already the active panel of its zone. */
export function showPanel(panelId: PanelId): void {
  if (!isSidebarPanelOpen(panelId)) togglePanel(panelId);
}

/**
 * Reorder a side toolbar's item (a toolbar icon dropped, or ⌃⌘↑/↓), before the item `before` in
 * its toolbar, or last: a left zone's panel among the panels of the shown worktree, an app-wide
 * button among the buttons, for every worktree. Items never leave their toolbar, so `before` in
 * another one changes nothing; the bottom zone's toggles don't move.
 */
export function reorderToolbarItem(id: ToolbarItemId, before: ToolbarItemId | null = null): void {
  if (id === before) return;
  const toolbar = itemToolbar(id);
  if (toolbar === "bottom" || (before !== null && itemToolbar(before) !== toolbar)) return;
  if (isToolbarAppItem(id)) {
    useAppPanelsStore
      .getState()
      .moveItem(id, before !== null && isToolbarAppItem(before) ? before : null);
    return;
  }
  const scoped = getCurrentWorktreeToolsBar();
  const stored = scoped.getState().leftEntries.map((entry) => entry.panelId);
  // As shown, then the stored ones of plugins that are gone.
  const entries = [...new Set([...getToolbarItems("left"), ...stored])]
    .filter((panelId): panelId is PanelId => panelId !== id && !isToolbarAppItem(panelId))
    .map((panelId) => ({ panelId }));
  const at = before ? entries.findIndex((e) => e.panelId === before) : -1;
  entries.splice(at === -1 ? entries.length : at, 0, { panelId: id });
  scoped.setState({ leftEntries: entries });
}
