import type { DockviewApi } from "dockview-react";

import type { LayoutKey } from "./active-worktree";
import { useAppPanelsStore } from "./app-panels";
import { usePanelBadgeStore } from "./panel-badges";
import type { PanelId, SideToolbar, SidebarZone, ToolbarItemId } from "./panel-config";
import { getSidebarPanelDef, isToolbarAppItem, itemToolbar } from "./panel-config";
import { getCurrentWorktreeToolsBar, useWorktreeToolsBar } from "./worktree-tools-bar";

/** Maps zone -> the state key for its active panel. */
export const ACTIVE_PANEL_KEY = { left: "activeLeftPanel", bottom: "activeBottomPanel" } as const;

/** Maps zone -> the state key for its entries array. */
export const ENTRIES_KEY = { left: "leftEntries", bottom: "bottomEntries" } as const;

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
  if (toolbar === "right") return [...useAppPanelsStore.getState().order];
  return getCurrentWorktreeToolsBar()
    .getState()
    .leftEntries.map((e) => e.panelId);
}

/** The visible panel of a sidebar zone, or null when the zone is collapsed. */
export function getActiveSidebarPanel(zone: SidebarZone): PanelId | null {
  return getCurrentWorktreeToolsBar().getState()[ACTIVE_PANEL_KEY[zone]];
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
  const key = ACTIVE_PANEL_KEY[getSidebarPanelDef(panelId).zone];
  const current = scoped.getState()[key];
  const nowActive = current !== panelId;
  scoped.setState({ [key]: nowActive ? panelId : null });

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
  const entries = scoped.getState().leftEntries.filter((e) => e.panelId !== id);
  const at = before ? entries.findIndex((e) => e.panelId === before) : -1;
  entries.splice(at === -1 ? entries.length : at, 0, { panelId: id });
  scoped.setState({ leftEntries: entries });
}
