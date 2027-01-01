/**
 * The app panels: the Resource Monitor, the notification center and Settings, shown as a column at
 * the window's right edge beside the right toolbar holding their buttons, rather than as their
 * popover or dialog (each one's panel mode). They are the app's, not a worktree's: the column stays
 * open, with the same panel, across worktree switches and on Home, and its width is kept per panel.
 * The order of their buttons is the app's too, the same in every worktree. The column shows one of
 * them at a time. Modes, order and widths are shared by every window (synced through
 * store-sync.ts); which panel the column shows is the window's own, kept for a reload in its
 * session storage. See docs/PANELS_AND_LAYOUT.md#app-panels.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { STORAGE_PREFIX } from "@/lib/env";
import { type PluginsState, isPluginPanelKey } from "@/plugins/plugin-state";

import {
  type OwnAppItemId,
  TOOLBAR_APP_ITEMS,
  type ToolbarAppItemId,
  pluginPanelsIn,
} from "./panel-config";
import { usePluginsStore } from "./plugins";
import { serverAppPanelsStorage } from "./server-storage";

export type AppPanelId = ToolbarAppItemId;

/** How an app panel opens: as its popover or dialog, or in the app panel column. */
export type AppPanelMode = "popover" | "panel";

/**
 * Each of Loxel's panels' width bounds in the column: Settings and the Resource Monitor need room, the
 * monitor's table its name column and first two columns at least, and all three at first.
 */
const OWN_PANEL_WIDTHS: Record<OwnAppItemId, { min: number; initial: number }> = {
  notifications: { min: 260, initial: 320 },
  settings: { min: 460, initial: 560 },
  resourceMonitor: { min: 600, initial: 760 },
};
const PLUGIN_PANEL_WIDTHS = { min: 260, initial: 340 };

export function appPanelWidths(id: AppPanelId): { min: number; initial: number } {
  return isPluginPanelKey(id) ? PLUGIN_PANEL_WIDTHS : OWN_PANEL_WIDTHS[id];
}

interface AppPanelsState {
  modes: Record<OwnAppItemId, AppPanelMode>;
  /**
   * The buttons in the right toolbar, in order; each one exactly once. Also holds those of plugins
   * that are gone, so they come back in their place (`appItemsNow`).
   */
  order: AppPanelId[];
  /** The panel the column shows, or null when it is closed. */
  open: AppPanelId | null;
  /** The widths the user gave the panels; the others have their initial width. */
  resized: Partial<Record<AppPanelId, number>>;
  setMode: (id: OwnAppItemId, mode: AppPanelMode) => void;
  setOpen: (id: AppPanelId | null) => void;
  setWidth: (id: AppPanelId, width: number) => void;
  /** Move `id`'s button before `before`'s, or last. */
  moveItem: (id: AppPanelId, before: AppPanelId | null) => void;
}

const INITIAL_MODES: Record<OwnAppItemId, AppPanelMode> = {
  resourceMonitor: "popover",
  notifications: "popover",
  settings: "popover",
};

/** Whether a saved value can name an app panel. A plugin's can, whether its plugin is there or not. */
function isAppPanel(value: unknown): value is AppPanelId {
  if (typeof value !== "string") return false;
  return (TOOLBAR_APP_ITEMS as readonly string[]).includes(value) || isPluginPanelKey(value);
}

/** The right toolbar's buttons now, in order: a plugin's only while its plugin is there. */
export function appItemsNow(order: readonly AppPanelId[], plugins: PluginsState): AppPanelId[] {
  const added = pluginPanelsIn("right", plugins);
  const isHere = (id: AppPanelId) => (isPluginPanelKey(id) ? added.includes(id) : true);
  return [...new Set([...order.filter(isHere), ...added])];
}

function shownPanel(open: AppPanelId | null, plugins: PluginsState): AppPanelId | null {
  if (open === null || !isPluginPanelKey(open)) return open;
  return pluginPanelsIn("right", plugins).includes(open) ? open : null;
}

/** The panel the column shows now: none once its plugin is gone. */
export function useShownAppPanel(): AppPanelId | null {
  return shownPanel(
    useAppPanelsStore((s) => s.open),
    usePluginsStore(),
  );
}

/** {@link useShownAppPanel} outside React. */
export function getShownAppPanel(): AppPanelId | null {
  return shownPanel(useAppPanelsStore.getState().open, usePluginsStore.getState());
}

/** A persisted record of the panels' values, keeping only those that pass `valid`. */
function savedRecord<T, R extends Partial<Record<AppPanelId, T>>>(
  saved: unknown,
  fallback: R,
  valid: (value: unknown) => value is T,
): R {
  const result = { ...fallback };
  if (typeof saved !== "object" || saved === null) return result;
  for (const [id, value] of Object.entries(saved)) {
    if (isAppPanel(id) && valid(value)) Object.assign(result, { [id]: value });
  }
  return result;
}

/** A persisted order: each known button once, in its saved place; the missing ones go last. */
function savedOrder(saved: unknown): AppPanelId[] {
  const placed = new Set<AppPanelId>(Array.isArray(saved) ? saved.filter(isAppPanel) : []);
  return [...placed, ...TOOLBAR_APP_ITEMS.filter((id) => !placed.has(id))];
}

/** `order` with `id` moved before `before`, or last. */
function movedItem(order: AppPanelId[], id: AppPanelId, before: AppPanelId | null): AppPanelId[] {
  const target = order.filter((other) => other !== id);
  const at = before ? target.indexOf(before) : -1;
  target.splice(at === -1 ? target.length : at, 0, id);
  return target;
}

const isMode = (value: unknown): value is AppPanelMode => value === "popover" || value === "panel";
const isWidth = (value: unknown): value is number => typeof value === "number" && value > 0;

/** What every window shares: each panel's mode, the buttons' order, and the widths. */
type SharedAppPanels = Pick<AppPanelsState, "modes" | "order" | "resized">;

/** The shared state from stored or synced data, each part checked and filled in. */
export function validSharedAppPanels(saved: unknown): SharedAppPanels {
  const raw = typeof saved === "object" && saved !== null ? (saved as Record<string, unknown>) : {};
  return {
    modes: savedRecord(raw.modes, INITIAL_MODES, isMode),
    order: savedOrder(raw.order),
    resized: savedRecord<number, Partial<Record<AppPanelId, number>>>(raw.resized, {}, isWidth),
  };
}

/** Where the window keeps the panel its column shows, so a reload of the window shows it again. */
const OPEN_SESSION_KEY = `${STORAGE_PREFIX}-appPanelOpen`;

/** The panel the window's column showed before a reload, if it still opens as a panel. */
function sessionOpen(modes: AppPanelsState["modes"]): AppPanelId | null {
  const saved = sessionStorage.getItem(OPEN_SESSION_KEY);
  return isAppPanel(saved) && hasPanelMode(saved, modes) ? saved : null;
}

/** Whether `id` opens in the column. A plugin's panel always does. */
function hasPanelMode(id: AppPanelId, modes: AppPanelsState["modes"]): boolean {
  return isPluginPanelKey(id) || modes[id] === "panel";
}

export const useAppPanelsStore = create<AppPanelsState>()(
  persist(
    (set) => ({
      modes: INITIAL_MODES,
      order: [...TOOLBAR_APP_ITEMS],
      open: null,
      resized: {},
      setMode: (id, mode) => set((s) => ({ modes: { ...s.modes, [id]: mode } })),
      setOpen: (open) => set({ open }),
      setWidth: (id, width) => set((s) => ({ resized: { ...s.resized, [id]: width } })),
      moveItem: (id, before) =>
        set((s) => (id === before ? s : { order: movedItem(s.order, id, before) })),
    }),
    {
      name: `${STORAGE_PREFIX}-app-panels`,
      storage: createJSONStorage(() => serverAppPanelsStorage),
      // The open panel is the window's own (session storage, below)
      partialize: ({ modes, order, resized }) => ({ modes, order, resized }),
      merge: (persisted, current) => {
        const shared = validSharedAppPanels(persisted);
        // Only a panel still in its panel mode reopens in the column.
        return { ...current, ...shared, open: sessionOpen(shared.modes) };
      },
    },
  ),
);

useAppPanelsStore.subscribe((state, prev) => {
  if (state.open === prev.open) return;
  if (state.open === null) sessionStorage.removeItem(OPEN_SESSION_KEY);
  else sessionStorage.setItem(OPEN_SESSION_KEY, state.open);
});

/**
 * Take another window's change to the shared state. A panel this window's column shows closes if
 * it no longer opens as a panel.
 */
export function applySharedAppPanels(saved: unknown): void {
  const shared = validSharedAppPanels(saved);
  const { open } = useAppPanelsStore.getState();
  useAppPanelsStore.setState({
    ...shared,
    ...(open !== null && !hasPanelMode(open, shared.modes) && { open: null }),
  });
}

/** Whether `id` opens in the app panel column rather than as its popover or dialog. */
export function opensAsPanel(id: AppPanelId): boolean {
  return hasPanelMode(id, useAppPanelsStore.getState().modes);
}

/** The width `id` has in the column: the one the user gave it, or its initial one. */
export function appPanelWidth(state: Pick<AppPanelsState, "resized">, id: AppPanelId): number {
  return state.resized[id] ?? appPanelWidths(id).initial;
}

/** Whether the column shows `id`. */
export function isAppPanelOpen(id: AppPanelId): boolean {
  return useAppPanelsStore.getState().open === id;
}
