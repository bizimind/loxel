/**
 * The app panels: the Resource Monitor, the notification center and Settings, shown as a column at
 * the window's edge beside the toolbar holding their button, rather than as their popover or
 * dialog (each one's panel mode). They are the app's, not a worktree's: the column stays open, with
 * the same panel, across worktree switches and on Home, and its width is kept per panel. The column
 * shows one of them at a time. See docs/PANELS_AND_LAYOUT.md#app-panels.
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

interface AppPanelsState {
  modes: Record<AppPanelId, AppPanelMode>;
  /** The panel the column shows, or null when it is closed. */
  open: AppPanelId | null;
  /** The widths the user gave the panels; the others have their initial width. */
  resized: Partial<Record<AppPanelId, number>>;
  setMode: (id: AppPanelId, mode: AppPanelMode) => void;
  setOpen: (id: AppPanelId | null) => void;
  setWidth: (id: AppPanelId, width: number) => void;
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

const isMode = (value: unknown): value is AppPanelMode => value === "popover" || value === "panel";
const isWidth = (value: unknown): value is number => typeof value === "number" && value > 0;

export const useAppPanelsStore = create<AppPanelsState>()(
  persist(
    (set) => ({
      modes: INITIAL_MODES,
      open: null,
      resized: {},
      setMode: (id, mode) => set((s) => ({ modes: { ...s.modes, [id]: mode } })),
      setOpen: (open) => set({ open }),
      setWidth: (id, width) => set((s) => ({ resized: { ...s.resized, [id]: width } })),
    }),
    {
      name: `${STORAGE_PREFIX}-app-panels`,
      storage: createJSONStorage(() => serverAppPanelsStorage),
      partialize: ({ modes, open, resized }) => ({ modes, open, resized }),
      merge: (persisted, current) => {
        const saved = (persisted ?? {}) as Partial<Record<keyof AppPanelsState, unknown>>;
        const modes = savedRecord(saved.modes, INITIAL_MODES, isMode);
        // Only a panel still in its panel mode reopens in the column.
        const open = isAppPanel(saved.open) && modes[saved.open] === "panel" ? saved.open : null;
        return {
          ...current,
          modes,
          open,
          resized: savedRecord<number, Partial<Record<AppPanelId, number>>>(
            saved.resized,
            {},
            isWidth,
          ),
        };
      },
    },
  ),
);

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
