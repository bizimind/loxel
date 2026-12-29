/**
 * Cross-tab store synchronization via WebSocket.
 *
 * When the server broadcasts a `store_updated` message (triggered by a PUT from
 * another tab), this module applies the incoming state to the local Zustand store
 * using structural sharing (reconcile) to preserve object references and avoid
 * unnecessary re-renders.
 */

import { localServerId } from "@/api/local-server";
import type { LogLevel } from "@/api/log-entry-model";
import { reconcile } from "@/lib/reconcile";

import { applySharedAppPanels, useAppPanelsStore } from "./app-panels";
import { parseBookmarks, useBrowserBookmarksStore } from "./browser-bookmarks";
import { TEMPLATES } from "./keybindings/keybinding-schema";
import {
  deriveKeybindingState,
  parseBindingOverrides,
  useKeybindingStore,
} from "./keybindings/keybinding-store";
import { otherServerProjectIds, useProjectStore, windowServerProjectIds } from "./projects";
import { useSearchStore } from "./search";
import { persistedSettings, useSettingsStore, withValidSettings } from "./settings-store";
import { useUIStore } from "./ui";
import { mergePersistedProjectStates, persistedProjectStates, useWorktreeStore } from "./worktrees";

// ---------------------------------------------------------------------------
// Sync target interface
// ---------------------------------------------------------------------------

interface SyncTarget {
  /** Return the current persisted slice from the store (same shape as partialize). */
  getState: () => Record<string, unknown>;
  /** Apply reconciled state as a partial update (shallow merge). */
  setState: (partial: Record<string, unknown>) => void;
  /** Optional: convert serialized form back to native types (e.g. arrays → Sets). */
  deserialize?: (raw: Record<string, unknown>) => Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

const syncTargets: Record<string, SyncTarget> = {
  settings: {
    getState: () => persistedSettings(useSettingsStore.getState()),
    setState: (partial) => useSettingsStore.setState(withValidSettings(partial)),
  },

  keybindings: {
    getState: () => {
      const s = useKeybindingStore.getState();
      return { activeTemplate: s.activeTemplate, overrides: s.overrides };
    },
    setState: (partial) => {
      const { activeTemplate } = partial;
      if (typeof activeTemplate !== "string" || !Object.hasOwn(TEMPLATES, activeTemplate)) return;
      const template = activeTemplate as keyof typeof TEMPLATES;
      const overrides = parseBindingOverrides(template, partial.overrides);
      useKeybindingStore.setState({
        activeTemplate: template,
        overrides,
        ...deriveKeybindingState(template, overrides),
      });
    },
  },

  ui: {
    getState: () => {
      const s = useUIStore.getState();
      return {
        diffViewMode: s.diffViewMode,
        showAllBranches: s.showAllBranches,
        diffFileTreeExpanded: s.diffFileTreeExpanded,
        favoriteBranches: s.favoriteBranches,
        logExcludedLevels: s.logExcludedLevels,
        logExcludedCategories: s.logExcludedCategories,
        logFilterSidebarOpen: s.logFilterSidebarOpen,
      };
    },
    setState: (partial) => useUIStore.setState(partial),
    // `darkMode` is resolved per window from the theme setting; a renderer from before it was,
    // which still syncs it, must not flip this window's editors and terminals.
    deserialize: ({ darkMode: _darkMode, ...raw }) => ({
      ...raw,
      favoriteBranches: new Set((raw.favoriteBranches as string[]) ?? []),
      logExcludedLevels: new Set((raw.logExcludedLevels as LogLevel[]) ?? []),
      logExcludedCategories: new Set((raw.logExcludedCategories as string[]) ?? []),
    }),
  },

  search: {
    getState: () => {
      const s = useSearchStore.getState();
      return { recentCustomPaths: s.recentCustomPaths };
    },
    setState: (partial) => useSearchStore.setState(partial),
  },

  worktrees: {
    // Only the persisted per-project lists, mirroring the store's partialize; merging keeps the
    // runtime worktree data (worktree lists, etc.).
    getState: () => ({ byProject: persistedProjectStates(useWorktreeStore.getState().byProject) }),
    setState: (partial) => {
      if (!partial.byProject || typeof partial.byProject !== "object") return;
      useWorktreeStore.setState({
        byProject: mergePersistedProjectStates(
          useWorktreeStore.getState().byProject,
          partial.byProject,
          localServerId(),
        ),
      });
    },
  },

  projects: {
    getState: () => {
      const s = useProjectStore.getState();
      return {
        sidebarExpanded: s.sidebarExpanded,
        sidebarWidth: s.sidebarWidth,
        expandedProjectIds: windowServerProjectIds(s.expandedProjectIds, s.projects),
      };
    },
    setState: (partial) => {
      const { expandedProjectIds: incoming } = partial;
      if (!Array.isArray(incoming)) {
        useProjectStore.setState(partial);
        return;
      }
      // The window's server's state names only its projects: other servers' stay as they are.
      const s = useProjectStore.getState();
      const ids = incoming.filter((id): id is string => typeof id === "string");
      const others = otherServerProjectIds(s.expandedProjectIds, s.projects);
      useProjectStore.setState({ ...partial, expandedProjectIds: [...ids, ...others] });
    },
  },

  // Modes, button placement and widths; which panel a window's column shows stays its own.
  "app-panels": {
    getState: () => {
      const { modes, sides, resized } = useAppPanelsStore.getState();
      return { modes, sides, resized };
    },
    setState: applySharedAppPanels,
  },

  "browser-bookmarks": {
    getState: () => ({ bookmarks: useBrowserBookmarksStore.getState().bookmarks }),
    setState: (partial) => useBrowserBookmarksStore.setState(partial),
    deserialize: (raw) => ({ bookmarks: parseBookmarks(raw) }),
  },
};

// ---------------------------------------------------------------------------
// Handler
// ---------------------------------------------------------------------------

/**
 * Apply an incoming store update from another tab. Uses structural sharing
 * (reconcile) to preserve object references and skip setState when the
 * incoming state matches the current state (echo suppression).
 */
export function applyStoreUpdate(key: string, incomingState: Record<string, unknown>): void {
  const target = syncTargets[key];
  if (!target) return;

  const deserialized = target.deserialize ? target.deserialize(incomingState) : incomingState;
  const current = target.getState();
  const reconciled = reconcile(current, deserialized);

  // Same reference → incoming matches current (echo or no-op), skip setState
  if (reconciled === current) return;

  target.setState(reconciled as Record<string, unknown>);
}
