/**
 * Canonical action registry — single source of truth for all app actions.
 * Used by the keybinding system, future command palette, and toolbar buttons.
 */

import { SPLIT_DIRECTIONS } from "@/api/panel-placement-model";
import type { SplitDirection } from "@/api/panel-placement-model";
import type { ToolchainSelectActionId } from "@/api/toolchain-status-model";
import { toolchainStatuses } from "@/api/toolchain-statuses";
import { getFocusedBrowserPanel } from "@/lib/browser-panel-targets";
import { activeGroupMaximizeLabel, canToggleActiveGroupMaximized } from "@/lib/center-maximize";
import type { EditorCodeActionId } from "@/lib/editor-code-actions";
import { canRunEditorCodeAction } from "@/lib/editor-code-actions";
import { getFocusedFindTarget } from "@/lib/find-targets";
import { isInCenterArea } from "@/lib/focus-navigation";
import { isFocusInCenter } from "@/lib/focus-targets";
import { getActiveEditorFile } from "@/lib/reveal-in-explorer";
import { canRenameActiveTab } from "@/lib/tab-rename";
import type { ThemePreference } from "@/lib/theme-preference";
import { THEME_PREFERENCE_LABELS, THEME_PREFERENCES } from "@/lib/theme-preference";
import { type PluginPanelKey, isPluginPanelKey } from "@/plugins/plugin-state";
import { useEditorIndentationStore } from "@/store/editor-indentation";
import { panelTypeNeedsWorktree } from "@/store/panel-config";
import { pluginPanels, usePluginsStore } from "@/store/plugins";
import { useSettingsStore } from "@/store/settings-store";
import { useWorktreeStore } from "@/store/worktrees";

/**
 * All action IDs in the application. Adding an action here automatically
 * makes it available for keybinding and command palette lookup.
 */
export type ActionId =
  | PluginPanelKey
  | "panel.new.terminal"
  | "panel.new.markdown"
  | "panel.new.drawing"
  | "panel.new.browser"
  | "panel.new.incognitoBrowser"
  | "panel.open.localdb"
  | "panel.close"
  | "panel.reopenClosed"
  | "panel.newTab"
  | "panel.rename"
  | "panel.toggleMaximize"
  | "browser.hardRefresh"
  | "browser.toggleBookmark"
  | `panel.split.${SplitDirection}`
  | `panel.split.${SplitPanelType}.${SplitDirection}`
  | "panel.next"
  | "panel.prev"
  | "panel.focus.1"
  | "panel.focus.2"
  | "panel.focus.3"
  | "panel.focus.4"
  | "panel.focus.5"
  | "panel.focus.6"
  | "panel.focus.7"
  | "panel.focus.8"
  | "panel.focus.9"
  | "panel.move.groupRight"
  | "panel.move.groupLeft"
  | "panel.move.groupUp"
  | "panel.move.groupDown"
  | "panel.move.newRight"
  | "panel.move.newLeft"
  | "panel.move.newUp"
  | "panel.move.newDown"
  | "panel.focus.right"
  | "panel.focus.left"
  | "panel.focus.up"
  | "panel.focus.down"
  | "toggle.projectFiles"
  | "toggle.changes"
  | "toggle.git"
  | "toggle.comments"
  | "toggle.logs"
  | "nav.project"
  | "nav.worktree"
  | "project.add"
  | "nav.commandPalette"
  | "nav.search"
  | "nav.openFile"
  | "nav.goToSymbol"
  | "nav.recentNotification"
  | "find.open"
  | "find.next"
  | "find.previous"
  | "sidebar.worktree.toggle"
  | "sidebar.toggleFocused"
  | "worktree.back"
  | "worktree.forward"
  | "worktree.new"
  | "worktree.delete"
  | "worktree.focus.1"
  | "worktree.focus.2"
  | "worktree.focus.3"
  | "worktree.focus.4"
  | "worktree.focus.5"
  | "worktree.focus.6"
  | "worktree.focus.7"
  | "worktree.focus.8"
  | "worktree.focus.9"
  | "worktree.focus.0"
  | "file.revealInExplorer"
  | "tree.focusNext"
  | "tree.focusPrevious"
  | "tree.focusFirstSibling"
  | "tree.focusLastSibling"
  | "tree.expandOrFocusChild"
  | "tree.collapseOrFocusParent"
  | "tree.toggleExpanded"
  | "tree.open"
  | "tree.rename"
  | "tree.openMenu"
  | "editor.changeIndentation"
  | "terminal.toggleBidiText"
  | ToolchainSelectActionId
  | EditorCodeActionId
  | "language.restartServers"
  | "worktree.manageRepoTrust"
  | "app.settings"
  | "app.resourceMonitor"
  | "app.quitKeepingTerminals"
  | "app.quitEndingTerminals"
  | "app.restart"
  | ThemeActionId;

/** The action that switches Settings > Appearance > Theme to one choice. */
export type ThemeActionId = `theme.${ThemePreference}`;

/** The theme a theme action switches to. */
export function themeOfAction(id: ThemeActionId): ThemePreference {
  const theme = THEME_PREFERENCES.find((t) => id === `theme.${t}`);
  if (!theme) throw new Error(`Unknown theme action: ${id}`);
  return theme;
}

/**
 * Center panel types that have "split as <type>" actions. `type` matches `CenterPanelDef.type`
 * in panel-config.ts (checked by keybinding-validation.test.ts).
 */
export const SPLIT_PANEL_TYPES = [
  { type: "terminal", label: "Terminal" },
  { type: "editor", label: "Markdown" },
  { type: "excalidraw", label: "Drawing" },
  { type: "browser", label: "Browser" },
] as const;
export type SplitPanelType = (typeof SPLIT_PANEL_TYPES)[number]["type"];

const DIRECTION_LABELS: Record<SplitDirection, string> = {
  right: "Right",
  left: "Left",
  up: "Up",
  down: "Down",
};

export type ActionCategory =
  | "panel"
  | "toggle"
  | "nav"
  | "sidebar"
  | "worktree"
  | "tree"
  | "editor"
  | "terminal"
  | "language"
  | "plugin"
  | "app";

export interface ActionDef {
  id: ActionId;
  label: string;
  /** What the command palette calls the action now, when that depends on the state it would change. */
  contextLabel?: () => string;
  /** Whether the state this action sets is the one in effect now; the palette marks it with a check. */
  isCurrent?: () => boolean;
  category: ActionCategory;
  hidden?: boolean;
  /**
   * Whether the action applies where keyboard focus is now. When it returns false the action's
   * key resolves as unbound and reaches the focused widget (terminal, editor, …).
   */
  isEnabled?: () => boolean;
  /**
   * An action this one may hold the same key as, which then runs whichever of the two is enabled
   * where focus is (this one, if both are). For a key that means different things by focus.
   */
  sharesKeyWith?: ActionId;
}

/** Whether the active center panel is a code editor tab (one that publishes its indentation). */
function isCodeEditorActive(): boolean {
  const active = getActiveEditorFile();
  return active !== null && useEditorIndentationStore.getState().byFile.has(active.editorKey);
}

function hasActiveWorktree(): boolean {
  return useWorktreeStore.getState().activeWorktree !== null;
}

/** Whether a center panel of `type` can open where the window is: Home holds only some. */
function canOpenPanelType(type: string): boolean {
  return hasActiveWorktree() || !panelTypeNeedsWorktree(type);
}

function isBrowserPanelFocused(): boolean {
  return getFocusedBrowserPanel() !== undefined;
}

/** Whether this window is the desktop app's, which can quit and restart; not a browser tab. */
function isDesktopApp(): boolean {
  return window.electronAPI !== undefined;
}

function isFindTargetFocused(): boolean {
  return getFocusedFindTarget() !== undefined;
}

/**
 * Canonical action definitions. Order determines command palette display order.
 * Derived lookups (by id, by category) are built below.
 */
export const ACTIONS: readonly ActionDef[] = [
  // Panel creation. Home (no worktree active) has only the panels that need no worktree.
  {
    id: "panel.new.terminal",
    label: "New Terminal",
    category: "panel",
    isEnabled: () => canOpenPanelType("terminal"),
  },
  {
    id: "panel.new.markdown",
    label: "New Markdown Editor",
    category: "panel",
    isEnabled: () => canOpenPanelType("editor"),
  },
  {
    id: "panel.new.drawing",
    label: "New Drawing",
    category: "panel",
    isEnabled: () => canOpenPanelType("excalidraw"),
  },
  {
    id: "panel.new.browser",
    label: "New Browser",
    category: "panel",
    isEnabled: () => canOpenPanelType("browser"),
  },
  {
    id: "panel.new.incognitoBrowser",
    label: "New Incognito Tab",
    category: "panel",
    isEnabled: () => canOpenPanelType("browser"),
  },
  {
    id: "panel.open.localdb",
    label: "Open Database",
    category: "panel",
    isEnabled: () => canOpenPanelType("localDb"),
  },

  // Panel management
  { id: "panel.close", label: "Close Panel", category: "panel" },
  { id: "panel.reopenClosed", label: "Reopen Closed Tab", category: "panel" },

  // New tab of the active panel's type, in its group
  { id: "panel.newTab", label: "New Tab (Same Type)", category: "panel" },

  // Inline rename of the active center tab; when that tab isn't renameable the key is left to
  // what focus holds: a browser panel's hard refresh, or the focused widget.
  { id: "panel.rename", label: "Rename Tab", category: "panel", isEnabled: canRenameActiveTab },

  {
    id: "panel.toggleMaximize",
    label: "Maximize / Restore Group",
    contextLabel: activeGroupMaximizeLabel,
    category: "panel",
    // Only from the center: elsewhere the key is left to what has focus (⌃⇧↩ as ↩ in a side panel).
    isEnabled: () => isInCenterArea() && canToggleActiveGroupMaximized(),
  },

  // Reload the focused browser panel's page, bypassing the cache.
  {
    id: "browser.hardRefresh",
    label: "Hard Refresh Browser Tab",
    category: "panel",
    isEnabled: isBrowserPanelFocused,
    sharesKeyWith: "panel.rename",
  },

  // Bookmark the focused browser panel's page, or remove its bookmark.
  {
    id: "browser.toggleBookmark",
    label: "Bookmark Browser Page",
    category: "panel",
    isEnabled: isBrowserPanelFocused,
  },

  // Split — new panel of the active panel's type, or of a specific type
  ...SPLIT_DIRECTIONS.map((dir): ActionDef => ({
    id: `panel.split.${dir}`,
    label: `Split ${DIRECTION_LABELS[dir]}`,
    category: "panel",
  })),
  ...SPLIT_PANEL_TYPES.flatMap(({ type, label }) =>
    SPLIT_DIRECTIONS.map((dir): ActionDef => ({
      id: `panel.split.${type}.${dir}`,
      label: `Split ${label} ${DIRECTION_LABELS[dir]}`,
      category: "panel",
      isEnabled: () => canOpenPanelType(type),
    })),
  ),

  { id: "panel.next", label: "Next Panel", category: "panel" },
  { id: "panel.prev", label: "Previous Panel", category: "panel" },
  { id: "panel.focus.1", label: "Focus Panel 1", category: "panel" },
  { id: "panel.focus.2", label: "Focus Panel 2", category: "panel" },
  { id: "panel.focus.3", label: "Focus Panel 3", category: "panel" },
  { id: "panel.focus.4", label: "Focus Panel 4", category: "panel" },
  { id: "panel.focus.5", label: "Focus Panel 5", category: "panel" },
  { id: "panel.focus.6", label: "Focus Panel 6", category: "panel" },
  { id: "panel.focus.7", label: "Focus Panel 7", category: "panel" },
  { id: "panel.focus.8", label: "Focus Panel 8", category: "panel" },
  { id: "panel.focus.9", label: "Focus Panel 9", category: "panel" },

  // Panel movement — to existing adjacent group
  { id: "panel.move.groupRight", label: "Move Right", category: "panel" },
  { id: "panel.move.groupLeft", label: "Move Left", category: "panel" },
  { id: "panel.move.groupUp", label: "Move Up", category: "panel" },
  { id: "panel.move.groupDown", label: "Move Down", category: "panel" },

  // Panel movement — always create new split
  { id: "panel.move.newRight", label: "Move to New Split Right", category: "panel" },
  { id: "panel.move.newLeft", label: "Move to New Split Left", category: "panel" },
  { id: "panel.move.newUp", label: "Move to New Split Above", category: "panel" },
  { id: "panel.move.newDown", label: "Move to New Split Below", category: "panel" },

  // Directional focus navigation
  { id: "panel.focus.right", label: "Focus Right", category: "panel" },
  { id: "panel.focus.left", label: "Focus Left", category: "panel" },
  { id: "panel.focus.up", label: "Focus Up", category: "panel" },
  { id: "panel.focus.down", label: "Focus Down", category: "panel" },

  // Sidebar panel toggles
  { id: "toggle.projectFiles", label: "Toggle Project Files", category: "toggle" },
  { id: "toggle.changes", label: "Toggle Changes", category: "toggle" },
  { id: "toggle.git", label: "Toggle Git", category: "toggle" },
  { id: "toggle.comments", label: "Toggle Comments", category: "toggle" },
  { id: "toggle.logs", label: "Toggle Logs", category: "toggle" },

  // Navigation
  { id: "nav.project", label: "Switch Project", category: "nav" },
  { id: "nav.worktree", label: "Switch Worktree", category: "nav" },
  { id: "nav.commandPalette", label: "Command Palette", category: "nav", hidden: true },
  { id: "nav.search", label: "Find in Files", category: "nav" },
  { id: "nav.openFile", label: "Open File", category: "nav" },
  { id: "nav.goToSymbol", label: "Go to Symbol in Workspace", category: "nav" },
  { id: "nav.recentNotification", label: "Go to Recent Notification", category: "nav" },

  // Find in the focused panel (browser, terminal). Elsewhere the key reaches the widget's own find.
  { id: "find.open", label: "Find", category: "nav", isEnabled: isFindTargetFocused },
  { id: "find.next", label: "Find Next", category: "nav", isEnabled: isFindTargetFocused },
  { id: "find.previous", label: "Find Previous", category: "nav", isEnabled: isFindTargetFocused },

  // Sidebar collapse
  { id: "sidebar.worktree.toggle", label: "Toggle Worktree Sidebar", category: "sidebar" },
  {
    id: "sidebar.toggleFocused",
    label: "Collapse/Expand Focused Sidebar or Panel",
    category: "sidebar",
    // Nothing to collapse in the center; let the key reach the terminal or editor there.
    isEnabled: () => !isFocusInCenter(),
  },

  // Project and worktree management
  { id: "project.add", label: "Add Project", category: "worktree" },
  { id: "worktree.back", label: "Go Back to Previous Worktree", category: "worktree" },
  { id: "worktree.forward", label: "Go Forward to Next Worktree", category: "worktree" },
  { id: "worktree.new", label: "New Worktree", category: "worktree" },
  { id: "worktree.delete", label: "Delete Worktree", category: "worktree" },
  { id: "worktree.focus.1", label: "Focus Worktree 1", category: "worktree" },
  { id: "worktree.focus.2", label: "Focus Worktree 2", category: "worktree" },
  { id: "worktree.focus.3", label: "Focus Worktree 3", category: "worktree" },
  { id: "worktree.focus.4", label: "Focus Worktree 4", category: "worktree" },
  { id: "worktree.focus.5", label: "Focus Worktree 5", category: "worktree" },
  { id: "worktree.focus.6", label: "Focus Worktree 6", category: "worktree" },
  { id: "worktree.focus.7", label: "Focus Worktree 7", category: "worktree" },
  { id: "worktree.focus.8", label: "Focus Worktree 8", category: "worktree" },
  { id: "worktree.focus.9", label: "Focus Last Worktree", category: "worktree" },
  { id: "worktree.focus.0", label: "Focus Worktree 10", category: "worktree" },

  // File
  { id: "file.revealInExplorer", label: "Reveal in Project Explorer", category: "nav" },

  // Tree — handled locally by tree components, not shown in command palette
  { id: "tree.focusNext", label: "Tree: Focus Next Row", category: "tree", hidden: true },
  { id: "tree.focusPrevious", label: "Tree: Focus Previous Row", category: "tree", hidden: true },
  {
    id: "tree.focusFirstSibling",
    label: "Tree: Focus First Entry in Folder",
    category: "tree",
    hidden: true,
  },
  {
    id: "tree.focusLastSibling",
    label: "Tree: Focus Last Entry in Folder",
    category: "tree",
    hidden: true,
  },
  {
    id: "tree.expandOrFocusChild",
    label: "Tree: Expand or Focus Child",
    category: "tree",
    hidden: true,
  },
  {
    id: "tree.collapseOrFocusParent",
    label: "Tree: Collapse or Focus Parent",
    category: "tree",
    hidden: true,
  },
  { id: "tree.toggleExpanded", label: "Tree: Toggle Folder", category: "tree", hidden: true },
  { id: "tree.open", label: "Tree: Open", category: "tree", hidden: true },
  { id: "tree.rename", label: "Tree: Rename", category: "tree", hidden: true },
  { id: "tree.openMenu", label: "Tree: Open Context Menu", category: "tree", hidden: true },

  // Editor
  {
    id: "editor.changeIndentation",
    label: "Editor: Change Indentation",
    category: "editor",
    isEnabled: isCodeEditorActive,
  },

  // Terminal
  {
    id: "terminal.toggleBidiText",
    label: "Terminal: Toggle Bidirectional Text",
    category: "terminal",
  },

  // Languages
  ...toolchainStatuses.map(({ selectAction: { id, label } }): ActionDef => ({
    id,
    label,
    category: "language",
    isEnabled: hasActiveWorktree,
  })),
  // Code actions of the focused editor's language servers, enabled only where one offers the kind
  ...(
    [
      ["codeAction.quickFix", "Quick Fix…"],
      ["codeAction.fixAll", "Fix All"],
      ["codeAction.organizeImports", "Organize Imports"],
      ["codeAction.sourceAction", "Source Action…"],
      ["codeAction.refactor", "Refactor…"],
    ] as const
  ).map(([id, label]): ActionDef => ({
    id,
    label,
    category: "language",
    isEnabled: () => canRunEditorCodeAction(id),
  })),
  {
    id: "language.restartServers",
    label: "Restart Language Servers",
    category: "language",
    isEnabled: hasActiveWorktree,
  },
  {
    id: "worktree.manageRepoTrust",
    label: "Manage Repository Trust",
    category: "worktree",
    isEnabled: hasActiveWorktree,
  },

  // App
  { id: "app.settings", label: "Open Settings", category: "app" },
  { id: "app.resourceMonitor", label: "Open Resource Monitor", category: "app" },
  ...THEME_PREFERENCES.map((theme): ActionDef => ({
    id: `theme.${theme}`,
    label: `Theme: ${THEME_PREFERENCE_LABELS[theme]}`,
    category: "app",
    isCurrent: () => useSettingsStore.getState().theme === theme,
  })),
  // Both explicit quits, whatever Quit Loxel does. The app menu offers the one it doesn't on ⌥⌘Q.
  // Only the desktop app can quit.
  {
    id: "app.quitKeepingTerminals",
    label: "Quit and Keep Terminals",
    category: "app",
    isEnabled: isDesktopApp,
  },
  {
    id: "app.quitEndingTerminals",
    label: "Quit and End Terminals",
    category: "app",
    isEnabled: isDesktopApp,
  },
  { id: "app.restart", label: "Restart Loxel", category: "app", isEnabled: isDesktopApp },
];

// --- Derived lookups ---

const actionDefMap = new Map<ActionId, ActionDef>(ACTIONS.map((a) => [a.id, a]));

/** An action per plugin panel, which opens it (or closes an open side panel). They come and go with the plugins. */
function pluginActions(): ActionDef[] {
  return pluginPanels(usePluginsStore.getState()).map(({ key, plugin, panel }) => ({
    id: key,
    label: plugin.name === panel.title ? `Open ${panel.title}` : `${plugin.name}: ${panel.title}`,
    category: "plugin",
    // The app-wide ones also work on Home.
    isEnabled: () => panel.place === "right" || hasActiveWorktree(),
  }));
}

/** Every action there is now: Loxel's own, then the plugins'. */
export function allActions(): ActionDef[] {
  return [...ACTIONS, ...pluginActions()];
}

export function getActionDef(id: ActionId): ActionDef | undefined {
  if (isPluginPanelKey(id)) return pluginActions().find((action) => action.id === id);
  return actionDefMap.get(id);
}

/** Whether one of the two actions declares that they may hold the same key. */
export function canShareBinding(a: ActionId, b: ActionId): boolean {
  return getActionDef(a)?.sharesKeyWith === b || getActionDef(b)?.sharesKeyWith === a;
}

export function getActionsByCategory(category: ActionCategory): ActionDef[] {
  return ACTIONS.filter((a) => a.category === category);
}

/** The IDs of Loxel's own actions. */
export const ACTION_IDS = new Set<ActionId>(ACTIONS.map((a) => a.id));

/**
 * Whether `id` can name an action. Any plugin panel's can, also while its plugin is off or removed,
 * so the user's shortcut for it is kept.
 */
export function isActionId(id: string): id is ActionId {
  return isPluginPanelKey(id) || (ACTION_IDS as ReadonlySet<string>).has(id);
}
