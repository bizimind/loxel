/**
 * Per-worktree tools bar state (entries, active panels, sidebar sizes).
 * Each worktree gets its own store instance via the worktree store factory.
 */
import type { ToolbarItemId, PanelId } from "./panel-config";
import {
  DEFAULT_ACTIVE_BOTTOM,
  DEFAULT_ACTIVE_LEFT,
  DEFAULT_ACTIVE_RIGHT,
  DEFAULT_TOOLBAR_ENTRIES,
  ZONE_INITIAL_SIZES,
} from "./panel-config";
import { createWorktreeStore } from "./worktree-store";

export interface SidebarSizes {
  left: number;
  bottom: number;
  right: number;
}

/** A toolbar's item, in its order: a tool panel's toggle, or an app-wide button (`panelId`). */
export interface ToolsBarEntry {
  panelId: ToolbarItemId;
}

export interface WorktreeToolsBarState {
  leftEntries: ToolsBarEntry[];
  bottomEntries: ToolsBarEntry[];
  rightEntries: ToolsBarEntry[];

  /** The zone's open tool panel. */
  activeLeftPanel: PanelId | null;
  activeBottomPanel: PanelId | null;
  activeRightPanel: PanelId | null;

  /** Last-known expanded size for each sidebar zone (for collapse/expand restoration). */
  sidebarSizes: SidebarSizes;
}

export const {
  useStore: useWorktreeToolsBar,
  getStore: getWorktreeToolsBar,
  getCurrent: getCurrentWorktreeToolsBar,
  purge: purgeToolsBarWorktree,
} = createWorktreeStore<WorktreeToolsBarState>(() => ({
  ...DEFAULT_TOOLBAR_ENTRIES,

  activeLeftPanel: DEFAULT_ACTIVE_LEFT,
  activeBottomPanel: DEFAULT_ACTIVE_BOTTOM,
  activeRightPanel: DEFAULT_ACTIVE_RIGHT,

  sidebarSizes: { ...ZONE_INITIAL_SIZES },
}));
