/**
 * Per-worktree tools bar state (entries, active panels, sidebar sizes).
 * Each worktree gets its own store instance via the worktree store factory.
 */
import type { PanelId } from "./panel-config";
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

/** A zone's tool panel, in its toolbar's order. The app-wide buttons after them are the app's. */
export interface ToolsBarEntry {
  panelId: PanelId;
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
