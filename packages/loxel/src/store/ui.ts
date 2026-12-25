import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { LogLevel } from "@/api/log-entry-model";
import { STORAGE_PREFIX } from "@/lib/env";
import { toggleSet } from "@/lib/set-utils";
import { readCachedDarkMode } from "@/lib/theme-cache";

import { serverUiStorage } from "./server-storage";

export type DiffViewMode = "split" | "unified";

interface UIState {
  /**
   * Resolved theme (from the theme setting and, for "system", the OS); set by useThemeSync, and
   * starting from the last session's until the settings load.
   */
  darkMode: boolean;

  // Diff view settings
  diffViewMode: DiffViewMode;
  setDiffViewMode: (mode: DiffViewMode) => void;

  // Branch favorites
  favoriteBranches: Set<string>;
  toggleFavoriteBranch: (name: string) => void;

  // Logs panel
  /** Levels to exclude from the logs panel. Empty = show all. */
  logExcludedLevels: Set<LogLevel>;
  toggleLogLevel: (level: LogLevel) => void;
  /** Categories to exclude from the logs panel. Empty = show all. */
  logExcludedCategories: Set<string>;
  toggleLogCategory: (cat: string) => void;
  /** Whether the filter sidebar is open. */
  logFilterSidebarOpen: boolean;
  setLogFilterSidebarOpen: (open: boolean) => void;
  /** Free-text filter applied to the logs panel. Empty = no text filter. */
  logTextFilter: string;
  setLogTextFilter: (value: string) => void;
}

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      darkMode: readCachedDarkMode(),

      diffViewMode: "split",
      setDiffViewMode: (mode) => set({ diffViewMode: mode }),

      favoriteBranches: new Set<string>(),
      toggleFavoriteBranch: (name) =>
        set((s) => ({ favoriteBranches: toggleSet(s.favoriteBranches, name) })),

      // Logs panel
      logExcludedLevels: new Set<LogLevel>(),
      toggleLogLevel: (level) =>
        set((s) => ({ logExcludedLevels: toggleSet(s.logExcludedLevels, level) })),
      logExcludedCategories: new Set<string>(),
      toggleLogCategory: (cat) =>
        set((s) => ({ logExcludedCategories: toggleSet(s.logExcludedCategories, cat) })),
      logFilterSidebarOpen: true,
      setLogFilterSidebarOpen: (open) => set({ logFilterSidebarOpen: open }),
      logTextFilter: "",
      setLogTextFilter: (value) => set({ logTextFilter: value }),
    }),
    {
      name: `${STORAGE_PREFIX}-ui`,
      storage: createJSONStorage(() => serverUiStorage),
      partialize: (state) => ({
        diffViewMode: state.diffViewMode,
        favoriteBranches: Array.from(state.favoriteBranches),
        logExcludedLevels: Array.from(state.logExcludedLevels),
        logExcludedCategories: Array.from(state.logExcludedCategories),
        logFilterSidebarOpen: state.logFilterSidebarOpen,
        logTextFilter: state.logTextFilter,
      }),
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as object),
        // Older versions persisted darkMode; it is now derived from the theme setting.
        darkMode: current.darkMode,
        favoriteBranches: new Set(
          (persisted as { favoriteBranches?: string[] })?.favoriteBranches ?? [],
        ),
        logExcludedLevels: new Set(
          (persisted as { logExcludedLevels?: LogLevel[] })?.logExcludedLevels ?? [],
        ),
        logExcludedCategories: new Set(
          (persisted as { logExcludedCategories?: string[] })?.logExcludedCategories ?? [],
        ),
      }),
    },
  ),
);
