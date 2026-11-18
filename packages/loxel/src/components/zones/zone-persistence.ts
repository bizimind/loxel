/**
 * The tool zones' state per worktree, kept across restarts: which panels each zone (left, bottom,
 * right) holds, in order, which one is open, and the zone's size. It lives in the worktree's
 * tools-bar store (worktree-tools-bar.ts) and is stored like a layout (layout-storage.ts), under
 * its own scope, so a window's reloads, multi-window rules and promote-on-close apply as they do
 * to the editor area's layout. A worktree whose zones were never stored on their own takes them
 * from the outer dockview layout that held them before (zone-migration.ts).
 */
import { useEffect, useState } from "react";

import { LAYOUT_VERSION as OUTER_LAYOUT_VERSION } from "@/components/dockview/default-layout";
import {
  type LayoutSource,
  LayoutWriter,
  fetchStoredLayout,
  forgetIfRemoved,
  parseVersionedLayout,
  persistsOnRestore,
  sharedLayoutCache,
} from "@/components/dockview/layout-storage";
import { isRecord } from "@/lib/is-record";
import { type LayoutKey, layoutWorktree } from "@/store/active-worktree";
import {
  isToolbarItem,
  isSidebarPanel,
  TOOLBAR_APP_ITEMS,
  type ToolbarItemId,
  toolbarItemZones,
  type PanelId,
  SIDEBAR_PANELS,
  ZONE_INITIAL_SIZES,
  ZONE_MIN_SIZES,
} from "@/store/panel-config";
import { type SidebarZone, getEffectiveLayoutConfig } from "@/store/settings-store";
import { ACTIVE_PANEL_KEY, ENTRIES_KEY } from "@/store/tools-bar";
import { type WorktreeToolsBarState, getWorktreeToolsBar } from "@/store/worktree-tools-bar";

import { zoneStateFromOuterLayout } from "./zone-migration";

/** The storage scope of the zones' state (see layout-storage.ts). */
export const ZONE_STATE_PREFIX = "zones";
/** Bump when the stored shape changes; older rows are then ignored. */
export const ZONE_STATE_VERSION = 1;
/** The scope the outer dockview stored its layout under, read once for the migration. */
const OUTER_LAYOUT_PREFIX = "outer";

/** One zone: its panels in toggle order, the open one (null while collapsed), and its size. */
export interface ZoneSlot {
  /** Its toolbar's items, in order: the panels it holds, and app-wide buttons in a side toolbar. */
  entries: ToolbarItemId[];
  active: PanelId | null;
  /** Width of a side zone, height of the bottom zone, in CSS px: its size while open. */
  size: number;
}

export type ZoneState = Record<SidebarZone, ZoneSlot>;

/** The fields of the tools-bar store the zones' state is kept in. */
type ZoneStoreFields = Pick<
  WorktreeToolsBarState,
  | "leftEntries"
  | "bottomEntries"
  | "rightEntries"
  | "activeLeftPanel"
  | "activeBottomPanel"
  | "activeRightPanel"
  | "sidebarSizes"
>;

/** The zones a new worktree starts with: the Settings > Layout defaults. */
export function createDefaultZoneState(): ZoneState {
  const { zoneDefaults, zonePanelOrder } = getEffectiveLayoutConfig();
  const slot = (zone: SidebarZone): ZoneSlot => {
    const defaults = zoneDefaults[zone];
    return {
      entries: [...zonePanelOrder[zone]],
      active: defaults ? defaults.activePanel : null,
      size: defaults ? defaults.size : ZONE_INITIAL_SIZES[zone],
    };
  };
  const state = { left: slot("left"), bottom: slot("bottom"), right: slot("right") };
  // Settings saved before a panel existed don't list it; it goes to its default zone.
  return parseZoneState(state) ?? state;
}

/**
 * A usable zones' state from stored or migrated data, or null when it isn't one at all. Unknown
 * items (panels and app-wide buttons) and items in a zone they aren't allowed in are dropped, a
 * panel listed twice keeps its first place, and every panel missing from all zones is added to its
 * default zone, so each panel is in exactly one zone; the app-wide buttons missing end the right
 * toolbar. An open panel must be in its zone; a size below the zone's minimum grows to it, and a
 * missing one takes the zone's initial size.
 */
export function parseZoneState(value: unknown): ZoneState | null {
  if (!isRecord(value)) return null;
  const { left, bottom, right } = value;
  if (!isRecord(left) || !isRecord(bottom) || !isRecord(right)) return null;

  const placed = new Set<ToolbarItemId>();
  const slot = (zone: SidebarZone, raw: Record<string, unknown>): ZoneSlot => {
    const entries: ToolbarItemId[] = [];
    for (const id of Array.isArray(raw.entries) ? raw.entries : []) {
      if (typeof id !== "string" || !isToolbarItem(id) || placed.has(id)) continue;
      if (!toolbarItemZones(id).includes(zone)) continue;
      placed.add(id);
      entries.push(id);
    }
    const size =
      typeof raw.size === "number" && Number.isFinite(raw.size) && raw.size > 0
        ? Math.max(raw.size, ZONE_MIN_SIZES[zone])
        : ZONE_INITIAL_SIZES[zone];
    const active =
      typeof raw.active === "string" && isSidebarPanel(raw.active) && entries.includes(raw.active)
        ? raw.active
        : null;
    return { entries, active, size };
  };
  // Left, bottom, right: the order decides where a panel listed twice stays
  const state: ZoneState = {
    left: slot("left", left),
    bottom: slot("bottom", bottom),
    right: slot("right", right),
  };
  for (const def of SIDEBAR_PANELS) {
    if (!placed.has(def.id)) state[def.defaultZone].entries.push(def.id);
  }
  // The app-wide buttons, in zones stored before they were items there, end the right toolbar.
  for (const id of TOOLBAR_APP_ITEMS) {
    if (!placed.has(id)) state.right.entries.push(id);
  }
  return state;
}

/** The zones' state a tools-bar store holds. */
export function zoneStateOf(store: ZoneStoreFields): ZoneState {
  const slot = (zone: SidebarZone): ZoneSlot => ({
    entries: store[ENTRIES_KEY[zone]].map((e) => e.panelId),
    active: store[ACTIVE_PANEL_KEY[zone]],
    size: store.sidebarSizes[zone],
  });
  return { left: slot("left"), bottom: slot("bottom"), right: slot("right") };
}

/** The tools-bar store fields that hold `state`. */
export function zoneStoreFields(state: ZoneState): ZoneStoreFields {
  return {
    leftEntries: state.left.entries.map((panelId) => ({ panelId })),
    bottomEntries: state.bottom.entries.map((panelId) => ({ panelId })),
    rightEntries: state.right.entries.map((panelId) => ({ panelId })),
    activeLeftPanel: state.left.active,
    activeBottomPanel: state.bottom.active,
    activeRightPanel: state.right.active,
    sidebarSizes: { left: state.left.size, bottom: state.bottom.size, right: state.right.size },
  };
}

function serialize(state: ZoneState): string {
  return JSON.stringify({ version: ZONE_STATE_VERSION, data: state });
}

/**
 * The stored zones' state of `key`: its own row, or else the zones of the outer dockview layout
 * stored for it before zones were stored on their own. Null when neither exists.
 */
export async function fetchZoneState(key: LayoutKey): Promise<ZoneState | null> {
  const own = await fetchStoredLayout(ZONE_STATE_PREFIX, key, (raw) =>
    parseZoneState(parseVersionedLayout(raw, ZONE_STATE_VERSION)),
  );
  if (own) return own;
  return fetchStoredLayout(OUTER_LAYOUT_PREFIX, key, (raw) => {
    const outer = parseVersionedLayout(raw, OUTER_LAYOUT_VERSION);
    return parseZoneState(zoneStateFromOuterLayout(outer));
  });
}

/** The zones' state of each worktree this window has shown, as last stored or settled. */
const zoneStateCache = sharedLayoutCache<ZoneState>(ZONE_STATE_PREFIX);
/** One writer for the window: only the shown worktree's zones change, one key at a time. */
const writer = new LayoutWriter(ZONE_STATE_PREFIX);
/** The snapshot last written or settled per key, so an unchanged state is never rewritten. */
const lastSaved = new Map<LayoutKey, string>();

let pagehideInstalled = false;
function installPagehideFlush(): void {
  if (pagehideInstalled) return;
  pagehideInstalled = true;
  // pagehide is the most reliable "page is going away" signal in both browsers and Electron
  // renderers — fires for navigation, reload, and window close.
  window.addEventListener("pagehide", () => writer.flushOnUnload());
}

/** Put `state` in the worktree's tools-bar store, record it, and write it when it should be. */
function settle(key: LayoutKey, state: ZoneState, source: LayoutSource): void {
  const worktree = layoutWorktree(key);
  if (!worktree) return;
  getWorktreeToolsBar(worktree).setState(zoneStoreFields(state));
  const snapshot = serialize(state);
  zoneStateCache.set(key, state);
  lastSaved.set(key, snapshot);
  if (persistsOnRestore(source)) writer.writeNow(key, snapshot);
}

/**
 * Keeps the shown worktree's zones' state stored: on the first show in this window it is loaded
 * into the worktree's tools-bar store (from the server, migrated from the outer layout, or the
 * Settings defaults), then every change to it is written (debounced, flushed when the worktree
 * changes, the hook unmounts or the page goes away). Returns whether `key`'s state is in the
 * store yet; the zones render only once it is. Home has no zones, so it is always ready.
 */
export function useZonePersistence(layoutKey: LayoutKey): boolean {
  const worktree = layoutWorktree(layoutKey);
  // Re-renders once a fetched state is in the store; the cache tells which keys are.
  const [, setLoaded] = useState(0);
  const hydrated = worktree === null || zoneStateCache.has(layoutKey);

  useEffect(installPagehideFlush, []);

  // Load the state, the first time this window shows the worktree.
  useEffect(() => {
    if (layoutWorktree(layoutKey) === null || zoneStateCache.has(layoutKey)) return;
    let cancelled = false;
    void fetchZoneState(layoutKey).then((stored) => {
      if (cancelled || zoneStateCache.has(layoutKey)) return;
      settle(layoutKey, stored ?? createDefaultZoneState(), stored ? "server" : "default");
      setLoaded((n) => n + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [layoutKey]);

  // Write each change, once the state is loaded.
  useEffect(() => {
    // Derived here: a new object on every call, it would re-run the effect on every render.
    const shown = layoutWorktree(layoutKey);
    if (shown === null || !hydrated) return;
    const store = getWorktreeToolsBar(shown);
    const unsubscribe = store.subscribe((state) => {
      const zones = zoneStateOf(state);
      const snapshot = serialize(zones);
      if (snapshot === lastSaved.get(layoutKey)) return;
      lastSaved.set(layoutKey, snapshot);
      zoneStateCache.set(layoutKey, zones);
      writer.queue(layoutKey, snapshot);
    });
    return () => {
      unsubscribe();
      writer.flush();
      // Leaving a worktree that was removed: a worktree later created there starts fresh.
      forgetIfRemoved(zoneStateCache, layoutKey);
    };
  }, [layoutKey, hydrated]);

  return hydrated;
}
