/**
 * The app panels: the Resource Monitor, the notification center and Settings, shown as a column at
 * the window's edge beside the toolbar holding their button, rather than as their popover or
 * dialog (each one's panel mode). They are the app's, not a worktree's: the column stays open, with
 * the same panel, across worktree switches and on Home, and its width is kept per panel. Where
 * their buttons sit (which side toolbar, in what order) is the app's too, the same in every
 * worktree. The column shows one of them at a time. Modes, placement and widths are shared by every
 * window (synced through store-sync.ts); which panel the column shows is the window's own, kept for
 * a reload in its session storage. See docs/PANELS_AND_LAYOUT.md#app-panels.
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { STORAGE_PREFIX } from "@/lib/env";

import { TOOLBAR_APP_ITEMS, type ToolbarAppItemId } from "./panel-config";
import { serverAppPanelsStorage } from "./server-storage";

export type AppPanelId = ToolbarAppItemId;

/** How an app panel opens: as its popover or dialog, or in the app panel column. */
export type AppPanelMode = "popover" | "panel";

/**
 * Each panel's width bounds in the column: Settings and the Resource Monitor need room, the
 * monitor's table its name column and first two columns at least, and all three at first.
 */
export const APP_PANEL_WIDTHS: Record<AppPanelId, { min: number; initial: number }> = {
  notifications: { min: 260, initial: 320 },
  settings: { min: 460, initial: 560 },
  resourceMonitor: { min: 600, initial: 760 },
};

/** A side toolbar that app buttons can sit in. */
export type AppItemSide = "left" | "right";

/** Which side toolbar each app button is in, in order there; each button is in exactly one. */
export type AppItemSides = Record<AppItemSide, AppPanelId[]>;

/** Where they start: all in the right toolbar, after its panels. */
const INITIAL_SIDES: AppItemSides = { left: [], right: [...TOOLBAR_APP_ITEMS] };

interface AppPanelsState {
  modes: Record<AppPanelId, AppPanelMode>;
  sides: AppItemSides;
  /** The panel the column shows, or null when it is closed. */
  open: AppPanelId | null;
  /** The widths the user gave the panels; the others have their initial width. */
  resized: Partial<Record<AppPanelId, number>>;
  setMode: (id: AppPanelId, mode: AppPanelMode) => void;
  setOpen: (id: AppPanelId | null) => void;
  setWidth: (id: AppPanelId, width: number) => void;
  /** Put `id` in `side`'s toolbar, before `before` there, or last. Within its side this reorders it. */
  placeItem: (id: AppPanelId, side: AppItemSide, before: AppPanelId | null) => void;
}

const INITIAL_MODES: Record<AppPanelId, AppPanelMode> = {
  resourceMonitor: "popover",
  notifications: "popover",
  settings: "popover",
};

function isAppPanel(value: unknown): value is AppPanelId {
  return (TOOLBAR_APP_ITEMS as readonly unknown[]).includes(value);
}

/** A persisted record of the panels' values, keeping only those that pass `valid`. */
function savedRecord<T, R extends Partial<Record<AppPanelId, T>>>(
  saved: unknown,
  fallback: R,
  valid: (value: unknown) => value is T,
): R {
  const result = { ...fallback };
  if (typeof saved !== "object" || saved === null) return result;
  for (const id of TOOLBAR_APP_ITEMS) {
    const value: unknown = (saved as Record<string, unknown>)[id];
    if (valid(value)) result[id] = value;
  }
  return result;
}

/** Persisted sides: each known button once, in its saved place; the ones missing end the right. */
function savedSides(saved: unknown): AppItemSides {
  if (typeof saved !== "object" || saved === null) return INITIAL_SIDES;
  const placed = new Set<AppPanelId>();
  const side = (name: AppItemSide): AppPanelId[] => {
    const raw: unknown = (saved as Record<string, unknown>)[name];
    if (!Array.isArray(raw)) return [];
    return raw.filter((id): id is AppPanelId => {
      if (!isAppPanel(id) || placed.has(id)) return false;
      placed.add(id);
      return true;
    });
  };
  const sides = { left: side("left"), right: side("right") };
  sides.right.push(...TOOLBAR_APP_ITEMS.filter((id) => !placed.has(id)));
  return sides;
}

/** `sides` with `id` moved to `side`, before `before` there or last. */
function placedItem(
  sides: AppItemSides,
  id: AppPanelId,
  side: AppItemSide,
  before: AppPanelId | null,
): AppItemSides {
  const without = (name: AppItemSide) => sides[name].filter((other) => other !== id);
  const target = without(side);
  const at = before ? target.indexOf(before) : -1;
  target.splice(at === -1 ? target.length : at, 0, id);
  return side === "left"
    ? { left: target, right: without("right") }
    : { left: without("left"), right: target };
}

const isMode = (value: unknown): value is AppPanelMode => value === "popover" || value === "panel";
const isWidth = (value: unknown): value is number => typeof value === "number" && value > 0;

/** What every window shares: each panel's mode, where the buttons sit, and the widths. */
type SharedAppPanels = Pick<AppPanelsState, "modes" | "sides" | "resized">;

/** The shared state from stored or synced data, each part checked and filled in. */
export function validSharedAppPanels(saved: unknown): SharedAppPanels {
  const raw = typeof saved === "object" && saved !== null ? (saved as Record<string, unknown>) : {};
  return {
    modes: savedRecord(raw.modes, INITIAL_MODES, isMode),
    sides: savedSides(raw.sides),
    resized: savedRecord<number, Partial<Record<AppPanelId, number>>>(raw.resized, {}, isWidth),
  };
}

/** Where the window keeps the panel its column shows, so a reload of the window shows it again. */
const OPEN_SESSION_KEY = `${STORAGE_PREFIX}-appPanelOpen`;

/** The panel the window's column showed before a reload, if it still opens as a panel. */
function sessionOpen(modes: Record<AppPanelId, AppPanelMode>): AppPanelId | null {
  const saved = sessionStorage.getItem(OPEN_SESSION_KEY);
  return isAppPanel(saved) && modes[saved] === "panel" ? saved : null;
}

export const useAppPanelsStore = create<AppPanelsState>()(
  persist(
    (set) => ({
      modes: INITIAL_MODES,
      sides: INITIAL_SIDES,
      open: null,
      resized: {},
      setMode: (id, mode) => set((s) => ({ modes: { ...s.modes, [id]: mode } })),
      setOpen: (open) => set({ open }),
      setWidth: (id, width) => set((s) => ({ resized: { ...s.resized, [id]: width } })),
      placeItem: (id, side, before) =>
        set((s) => (id === before ? s : { sides: placedItem(s.sides, id, side, before) })),
    }),
    {
      name: `${STORAGE_PREFIX}-app-panels`,
      storage: createJSONStorage(() => serverAppPanelsStorage),
      // The open panel is the window's own (session storage, below)
      partialize: ({ modes, sides, resized }) => ({ modes, sides, resized }),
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
    ...(open !== null && shared.modes[open] !== "panel" && { open: null }),
  });
}

/** The side toolbar holding `id`'s button. */
export function appItemSide(state: Pick<AppPanelsState, "sides">, id: AppPanelId): AppItemSide {
  return state.sides.left.includes(id) ? "left" : "right";
}

/** Whether `id` opens in the app panel column rather than as its popover or dialog. */
export function opensAsPanel(id: AppPanelId): boolean {
  return useAppPanelsStore.getState().modes[id] === "panel";
}

/** The width `id` has in the column: the one the user gave it, or its initial one. */
export function appPanelWidth(state: Pick<AppPanelsState, "resized">, id: AppPanelId): number {
  return state.resized[id] ?? APP_PANEL_WIDTHS[id].initial;
}

/** Whether the column shows `id`. */
export function isAppPanelOpen(id: AppPanelId): boolean {
  return useAppPanelsStore.getState().open === id;
}
