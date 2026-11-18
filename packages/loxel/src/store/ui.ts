import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { LogLevel } from "@/api/log-entry-model";
import { STORAGE_PREFIX } from "@/lib/env";
import {
  type ColumnId,
  type GroupChoices,
  RESOURCE_GROUPS,
  type ResourceGroup,
} from "@/lib/resource-tree";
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

  // Notification center
  /**
   * Counts requests to open or close the bell's popover (switching from the panel opens it, its
   * shortcut and ⌃⇧Space toggle it); not persisted.
   */
  notificationsPopoverToggles: number;
  toggleNotificationsPopover: () => void;

  // Graph settings
  showAllBranches: boolean;
  setShowAllBranches: (show: boolean) => void;

  // Diff file tree expansion toggle (global preference)
  diffFileTreeExpanded: boolean;
  setDiffFileTreeExpanded: (expanded: boolean) => void;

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

  /** The groups the user showed or hid in the Resource Monitor. See `isGroupShown`. */
  resourceMonitorGroups: GroupChoices;
  setResourceMonitorGroups: (chosen: GroupChoices) => void;
  /** The columns the user showed or hid in the Resource Monitor. See `isColumnShown`. */
  resourceMonitorShown: Readonly<Partial<Record<ColumnId, boolean>>>;
  setResourceMonitorShown: (column: ColumnId, shown: boolean) => void;
  /** Column widths of the Resource Monitor in px. Columns the user did not resize are left out. */
  resourceMonitorColumns: Record<string, number>;
  /** Set a column's width, or go back to the default with null. */
  setResourceMonitorColumn: (column: string, width: number | null) => void;
}

/**
 * What the user chose, from the list of hidden groups that older versions saved. The list held the
 * defaults too, and browser pages were hidden in them, so that alone is no choice.
 */
function choicesFromHidden(hidden: readonly ResourceGroup[]): GroupChoices {
  const hiddenThen: readonly ResourceGroup[] = ["editors", "browserPages", "diffs"];
  const chosen: Partial<Record<ResourceGroup, boolean>> = {};
  for (const { id } of RESOURCE_GROUPS) {
    const isShown = !hidden.includes(id);
    if (isShown === hiddenThen.includes(id)) chosen[id] = isShown;
  }
  // The user picked Only Terminals.
  const others = ["languageServers", "detached", "loxel", ...hiddenThen] as const;
  if (!hidden.includes("terminals") && others.every((id) => hidden.includes(id))) {
    chosen.browserPages = false;
    chosen.tools = false;
  }
  return chosen;
}

function savedGroups(persisted: unknown): GroupChoices {
  const { resourceMonitorGroups, resourceMonitorHidden } = (persisted ?? {}) as {
    resourceMonitorGroups?: GroupChoices;
    resourceMonitorHidden?: ResourceGroup[];
  };
  if (resourceMonitorGroups) return resourceMonitorGroups;
  return resourceMonitorHidden ? choicesFromHidden(resourceMonitorHidden) : {};
}

export const useUIStore = create<UIState>()(
  persist(
    (set) => ({
      darkMode: readCachedDarkMode(),

      diffViewMode: "split",
      setDiffViewMode: (mode) => set({ diffViewMode: mode }),

      notificationsPopoverToggles: 0,
      toggleNotificationsPopover: () =>
        set((s) => ({ notificationsPopoverToggles: s.notificationsPopoverToggles + 1 })),

      showAllBranches: true,
      setShowAllBranches: (show) => set({ showAllBranches: show }),

      diffFileTreeExpanded: true,
      setDiffFileTreeExpanded: (expanded) => set({ diffFileTreeExpanded: expanded }),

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

      resourceMonitorGroups: {},
      setResourceMonitorGroups: (chosen) =>
        set((s) => ({ resourceMonitorGroups: { ...s.resourceMonitorGroups, ...chosen } })),
      resourceMonitorShown: {},
      setResourceMonitorShown: (column, shown) =>
        set((s) => ({ resourceMonitorShown: { ...s.resourceMonitorShown, [column]: shown } })),
      resourceMonitorColumns: {},
      setResourceMonitorColumn: (column, width) =>
        set((s) => {
          const { [column]: _previous, ...others } = s.resourceMonitorColumns;
          return {
            resourceMonitorColumns: width === null ? others : { ...others, [column]: width },
          };
        }),
    }),
    {
      name: `${STORAGE_PREFIX}-ui`,
      storage: createJSONStorage(() => serverUiStorage),
      partialize: (state) => ({
        diffViewMode: state.diffViewMode,
        showAllBranches: state.showAllBranches,
        diffFileTreeExpanded: state.diffFileTreeExpanded,
        favoriteBranches: Array.from(state.favoriteBranches),
        logExcludedLevels: Array.from(state.logExcludedLevels),
        logExcludedCategories: Array.from(state.logExcludedCategories),
        logFilterSidebarOpen: state.logFilterSidebarOpen,
        logTextFilter: state.logTextFilter,
        resourceMonitorGroups: state.resourceMonitorGroups,
        resourceMonitorShown: state.resourceMonitorShown,
        resourceMonitorColumns: state.resourceMonitorColumns,
      }),
      merge: (persisted, current) => ({
        ...current,
        ...(persisted as object),
        resourceMonitorGroups: savedGroups(persisted),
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
