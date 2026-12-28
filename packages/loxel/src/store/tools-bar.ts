import type { DockviewApi } from "dockview-react";

import type { LayoutKey } from "./active-worktree";
import { appItemSide, useAppPanelsStore } from "./app-panels";
import { usePanelBadgeStore } from "./panel-badges";
import type { PanelId, ToolbarItemId } from "./panel-config";
import { ALLOWED_ZONES, isToolbarAppItem } from "./panel-config";
import type { SidebarZone } from "./settings-store";
import type { ToolsBarEntry } from "./worktree-tools-bar";
import { getCurrentWorktreeToolsBar, useWorktreeToolsBar } from "./worktree-tools-bar";

/** Maps zone -> the state key for its active panel. */
export const ACTIVE_PANEL_KEY = {
  left: "activeLeftPanel",
  bottom: "activeBottomPanel",
  right: "activeRightPanel",
} as const;

/** Maps zone -> the state key for its entries array. */
export const ENTRIES_KEY = {
  left: "leftEntries",
  bottom: "bottomEntries",
  right: "rightEntries",
} as const;

/** Find which zone a panel is in, or null if not present. */
function findPanelZone(
  panelId: PanelId,
  leftEntries: ToolsBarEntry[],
  bottomEntries: ToolsBarEntry[],
  rightEntries: ToolsBarEntry[],
): SidebarZone | null {
  if (leftEntries.some((e) => e.panelId === panelId)) return "left";
  if (bottomEntries.some((e) => e.panelId === panelId)) return "bottom";
  if (rightEntries.some((e) => e.panelId === panelId)) return "right";
  return null;
}

/** The zone a sidebar panel's tool bar icon is in, or null if it has none. */
export function getSidebarPanelZone(panelId: PanelId): SidebarZone | null {
  const { leftEntries, bottomEntries, rightEntries } = getCurrentWorktreeToolsBar().getState();
  return findPanelZone(panelId, leftEntries, bottomEntries, rightEntries);
}

/** Whether a tool panel is shown: the open panel of its zone. */
export function useSidebarPanelShown(panelId: PanelId): boolean {
  return useWorktreeToolsBar(
    (s) =>
      s.activeLeftPanel === panelId ||
      s.activeBottomPanel === panelId ||
      s.activeRightPanel === panelId,
  );
}

/**
 * The zone whose toolbar holds an item, or null if none does: a panel's in the shown worktree, an
 * app-wide button's in every worktree.
 */
export function getToolbarItemZone(id: ToolbarItemId): SidebarZone | null {
  if (isToolbarAppItem(id)) return appItemSide(useAppPanelsStore.getState(), id);
  const { leftEntries, bottomEntries, rightEntries } = getCurrentWorktreeToolsBar().getState();
  return findPanelZone(id, leftEntries, bottomEntries, rightEntries);
}

/** A side toolbar's items in order: its zone's panels, then the app-wide buttons on that side. */
export function getToolbarItems(zone: "left" | "right"): ToolbarItemId[] {
  const panels = getCurrentWorktreeToolsBar().getState()[ENTRIES_KEY[zone]];
  return [...panels.map((e) => e.panelId), ...useAppPanelsStore.getState().sides[zone]];
}

/** The visible panel of a sidebar zone, or null when the zone is collapsed. */
export function getActiveSidebarPanel(zone: SidebarZone): PanelId | null {
  return getCurrentWorktreeToolsBar().getState()[ACTIVE_PANEL_KEY[zone]];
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
  const state = scoped.getState();
  const { leftEntries, bottomEntries, rightEntries } = state;
  const zone = findPanelZone(panelId, leftEntries, bottomEntries, rightEntries);
  if (!zone) return;

  const key = ACTIVE_PANEL_KEY[zone];
  const current = state[key];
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
  const state = getCurrentWorktreeToolsBar().getState();
  const zone = findPanelZone(panelId, state.leftEntries, state.bottomEntries, state.rightEntries);
  if (!zone || state[ACTIVE_PANEL_KEY[zone]] === panelId) return;
  togglePanel(panelId);
}

/**
 * Move a toolbar item to a zone (a toolbar icon or a panel header dropped on it), before the item
 * `beforePanel` in it, or at the end. Within its own zone this reorders it. An open panel stays open
 * in its new zone, which then shows it. A zone's panels come before the app-wide buttons, so a panel
 * put before a button goes last among the panels, and a button put before a panel first among the
 * buttons.
 */
export function movePanelToZone(
  panelId: ToolbarItemId,
  toZone: SidebarZone,
  beforePanel: ToolbarItemId | null = null,
): void {
  if (isToolbarAppItem(panelId)) {
    if (toZone === "bottom" || panelId === beforePanel) return;
    const { sides, placeItem } = useAppPanelsStore.getState();
    const before =
      beforePanel === null || isToolbarAppItem(beforePanel)
        ? beforePanel
        : (sides[toZone].find((id) => id !== panelId) ?? null);
    placeItem(panelId, toZone, before);
    return;
  }
  const scoped = getCurrentWorktreeToolsBar();
  const state = scoped.getState();
  const fromZone = findPanelZone(
    panelId,
    state.leftEntries,
    state.bottomEntries,
    state.rightEntries,
  );
  if (!fromZone || panelId === beforePanel) return;
  if (!ALLOWED_ZONES[panelId].includes(toZone)) return;

  const fromKey = ENTRIES_KEY[fromZone];
  const toKey = ENTRIES_KEY[toZone];
  const without = (key: (typeof ENTRIES_KEY)[SidebarZone]) =>
    state[key].filter((e) => e.panelId !== panelId);
  const target = fromZone === toZone ? without(toKey) : [...state[toKey]];
  const at = beforePanel ? target.findIndex((e) => e.panelId === beforePanel) : -1;
  target.splice(at === -1 ? target.length : at, 0, { panelId });

  const wasActive = state[ACTIVE_PANEL_KEY[fromZone]] === panelId;
  scoped.setState({
    ...(fromZone !== toZone && { [fromKey]: without(fromKey) }),
    [toKey]: target,
    ...(fromZone !== toZone &&
      wasActive && { [ACTIVE_PANEL_KEY[fromZone]]: null, [ACTIVE_PANEL_KEY[toZone]]: panelId }),
  });
}
