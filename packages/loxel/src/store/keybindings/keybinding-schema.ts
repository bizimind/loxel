/**
 * Keybinding schema: binding templates, display labels, and validation.
 */

import { SPLIT_DIRECTIONS } from "@/api/panel-placement-model";
import type { SplitDirection } from "@/api/panel-placement-model";
import { toolchainStatuses } from "@/api/toolchain-statuses";
import { THEME_PREFERENCES } from "@/lib/theme-preference";

import type { ActionId, SplitPanelType } from "./action-registry";
import { ACTIONS, ACTION_IDS, SPLIT_PANEL_TYPES, canShareBinding } from "./action-registry";
import type { KeyBinding } from "./key-combo";
import { bindingsOverlap, normalizeKeyBinding } from "./key-combo";

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

/** Maps every action to one or more key bindings. */
export type BindingTemplate = Readonly<Record<ActionId, readonly KeyBinding[]>>;

// Additional templates (vscode, jetbrains) tracked in #493 — add here when real bindings exist.
export type TemplateName = "loxel";

/** Build a BindingTemplate from raw string definitions, normalizing all bindings. */
function buildTemplate(raw: Record<string, readonly string[]>): BindingTemplate {
  const result = {} as Record<ActionId, KeyBinding[]>;
  for (const [actionId, bindings] of Object.entries(raw)) {
    if (!ACTION_IDS.has(actionId as ActionId)) {
      throw new Error(`buildTemplate: unknown action id "${actionId}"`);
    }
    result[actionId as ActionId] = bindings.map(normalizeKeyBinding);
  }
  return result as BindingTemplate;
}

/**
 * Chord leader for split actions: ⌘\ then an arrow splits the active panel, ⌘\ then a panel-type
 * key then an arrow splits as that type, ⌘\ then ⇧+arrow moves the active tab into a new split.
 * Ending with Enter instead of an arrow opens a new tab in the active group.
 */
const SPLIT_LEADER = "Cmd+Backslash";

const DIRECTION_KEYS: Record<SplitDirection, string> = {
  right: "ArrowRight",
  left: "ArrowLeft",
  up: "ArrowUp",
  down: "ArrowDown",
};

const SPLIT_TYPE_KEYS: Record<SplitPanelType, string> = {
  terminal: "T",
  editor: "M",
  excalidraw: "D",
  browser: "B",
};

/** "⌘\ then <type letter> then Enter": open a panel of that type as a tab in the active group. */
function newTabChord(type: SplitPanelType): string {
  return `${SPLIT_LEADER} ${SPLIT_TYPE_KEYS[type]} Enter`;
}

const MOVE_TO_NEW_SPLIT_ACTIONS = {
  right: "panel.move.newRight",
  left: "panel.move.newLeft",
  up: "panel.move.newUp",
  down: "panel.move.newDown",
} as const satisfies Record<SplitDirection, ActionId>;

const SPLIT_CHORDS: Record<string, readonly string[]> = Object.fromEntries(
  SPLIT_DIRECTIONS.flatMap((dir) => {
    const arrow = DIRECTION_KEYS[dir];
    return [
      [`panel.split.${dir}`, [`${SPLIT_LEADER} ${arrow}`]],
      [MOVE_TO_NEW_SPLIT_ACTIONS[dir], [`${SPLIT_LEADER} Shift+${arrow}`]],
      ...SPLIT_PANEL_TYPES.map(({ type }) => [
        `panel.split.${type}.${dir}`,
        [`${SPLIT_LEADER} ${SPLIT_TYPE_KEYS[type]} ${arrow}`],
      ]),
    ];
  }),
);

/**
 * Default bindings. The arrow-key layers avoid macOS text editing, Monaco and Rectangle's ⌃⌥+arrow
 * snapping: ⌃⇧+arrow moves focus, ⌃⌘+arrow moves the active tab, and splits live behind the ⌘\
 * chord. ⌃⌥⌫ (Rectangle's Restore) is left unbound.
 */
export const LOXEL_DEFAULT_TEMPLATE: BindingTemplate = buildTemplate({
  // New panel as a tab in the active group: direct keys use the split chord's type letters, and
  // the chord ends with Enter instead of an arrow.
  "panel.new.terminal": ["Cmd+T", "Ctrl+Shift+Backtick", newTabChord("terminal")],
  "panel.new.markdown": ["Cmd+Shift+M", newTabChord("editor")],
  "panel.new.drawing": ["Cmd+Shift+D", newTabChord("excalidraw")],
  // ⌘N is first so hints that show one key (the empty-group watermark) show it.
  "panel.new.browser": ["Cmd+N", "Cmd+Shift+B", newTabChord("browser")],
  // Chrome's key. The app menu's New Window gives it up: macOS menus take their keys first.
  "panel.new.incognitoBrowser": ["Cmd+Shift+N"],
  "panel.newTab": [`${SPLIT_LEADER} Enter`],
  "panel.open.localdb": [],
  "panel.close": ["Cmd+W"],
  "panel.reopenClosed": ["Cmd+Shift+T"],
  // Free in Monaco (its Refactor is ⌃⇧R on macOS); dev builds' Force Reload menu item has no key
  // (electron/main.ts). The two share it: browser tabs can't be renamed, so which one runs depends
  // on whether a browser panel has focus.
  "panel.rename": ["Cmd+Shift+R"],
  "browser.hardRefresh": ["Cmd+Shift+R"],
  // Browsers' key; only taken while a browser panel has focus, so Monaco keeps its ⌘D elsewhere.
  "browser.toggleBookmark": ["Cmd+D"],
  // Beside ⌃⇧+arrow, which moves between the groups this hides. ⇧⌘↩ is Monaco's Insert Line Above.
  "panel.toggleMaximize": ["Ctrl+Shift+Enter"],
  ...SPLIT_CHORDS,
  "panel.next": ["Cmd+Shift+BracketRight", "Ctrl+Tab"],
  "panel.prev": ["Cmd+Shift+BracketLeft", "Ctrl+Shift+Tab"],
  "panel.focus.1": ["Cmd+1"],
  "panel.focus.2": ["Cmd+2"],
  "panel.focus.3": ["Cmd+3"],
  "panel.focus.4": ["Cmd+4"],
  "panel.focus.5": ["Cmd+5"],
  "panel.focus.6": ["Cmd+6"],
  "panel.focus.7": ["Cmd+7"],
  "panel.focus.8": ["Cmd+8"],
  "panel.focus.9": ["Cmd+9"],
  // Panel move to existing group (fallback: new split)
  "panel.move.groupRight": ["Ctrl+Cmd+ArrowRight"],
  "panel.move.groupLeft": ["Ctrl+Cmd+ArrowLeft"],
  "panel.move.groupUp": ["Ctrl+Cmd+ArrowUp"],
  "panel.move.groupDown": ["Ctrl+Cmd+ArrowDown"],
  // Directional focus navigation: center tabs/groups, side tool bars and the worktree sidebar
  "panel.focus.right": ["Ctrl+Shift+ArrowRight"],
  "panel.focus.left": ["Ctrl+Shift+ArrowLeft"],
  "panel.focus.up": ["Ctrl+Shift+ArrowUp"],
  "panel.focus.down": ["Ctrl+Shift+ArrowDown"],
  "toggle.projectFiles": ["Cmd+Shift+E"],
  "toggle.changes": ["Cmd+Shift+C"],
  "toggle.git": ["Ctrl+Shift+G"],
  "toggle.comments": ["Ctrl+Shift+R"],
  "toggle.logs": ["Ctrl+Shift+L"],
  "sidebar.worktree.toggle": ["Ctrl+Alt+B"],
  // Context-aware: collapses/expands the worktree sidebar or side zone that holds focus
  "sidebar.toggleFocused": ["Ctrl+Shift+Space"],
  "nav.project": ["Cmd+Alt+P"],
  "nav.worktree": ["Cmd+Alt+W"],
  "nav.commandPalette": ["Cmd+Shift+P"],
  "nav.search": ["Cmd+Shift+F"],
  "nav.openFile": ["Cmd+P"],
  // JetBrains' Go to Symbol; ⌘T (VS Code's) is New Terminal here.
  "nav.goToSymbol": ["Cmd+Alt+O"],
  "nav.recentNotification": ["Ctrl+Backtick"],
  // Context-aware: only while focus is in a panel with a find bar (browser, terminal)
  "find.open": ["Cmd+F"],
  "find.next": ["Cmd+G"],
  "find.previous": ["Cmd+Shift+G"],
  "file.revealInExplorer": ["Cmd+Alt+E"],
  // Worktree management
  "worktree.back": ["Ctrl+Alt+BracketLeft"],
  "worktree.forward": ["Ctrl+Alt+BracketRight"],
  "worktree.new": ["Ctrl+Alt+N"],
  // Unbound by default: Rectangle's Restore takes ⌃⌥⌫ globally. Palette / context menu.
  "worktree.delete": [],
  "worktree.focus.1": ["Ctrl+Alt+1"],
  "worktree.focus.2": ["Ctrl+Alt+2"],
  "worktree.focus.3": ["Ctrl+Alt+3"],
  "worktree.focus.4": ["Ctrl+Alt+4"],
  "worktree.focus.5": ["Ctrl+Alt+5"],
  "worktree.focus.6": ["Ctrl+Alt+6"],
  "worktree.focus.7": ["Ctrl+Alt+7"],
  "worktree.focus.8": ["Ctrl+Alt+8"],
  "worktree.focus.9": ["Ctrl+Alt+9"],
  "worktree.focus.0": ["Ctrl+Alt+0"],
  // Tree-local actions. The global keybinding listener ignores these; tree panels resolve them
  // when focus is inside the tree.
  "tree.focusNext": ["ArrowDown"],
  "tree.focusPrevious": ["ArrowUp"],
  "tree.focusFirstSibling": ["Cmd+ArrowUp"],
  "tree.focusLastSibling": ["Cmd+ArrowDown"],
  "tree.expandOrFocusChild": ["ArrowRight"],
  "tree.collapseOrFocusParent": ["ArrowLeft"],
  "tree.toggleExpanded": ["Space"],
  "tree.open": ["Enter"],
  "tree.rename": ["F2", "Shift+F6"],
  "tree.openMenu": ["Shift+F10"],
  "editor.changeIndentation": [],
  ...Object.fromEntries(toolchainStatuses.map(({ selectAction }) => [selectAction.id, []])),
  // Code actions, enabled only in an editor whose language server offers them. Quick Fix and
  // Organize Imports keep Monaco's keys; Monaco's Refactor key (⌃⇧R) is Toggle Comments here.
  "codeAction.quickFix": ["Cmd+Period"],
  "codeAction.fixAll": ["Ctrl+Shift+Period"],
  "codeAction.organizeImports": ["Alt+Shift+O"],
  "codeAction.sourceAction": ["Ctrl+Alt+S"],
  "codeAction.refactor": ["Ctrl+Alt+R"],
  "terminal.toggleBidiText": [],
  "language.restartServers": [],
  "worktree.manageRepoTrust": [],
  "project.add": [],
  "app.settings": ["Cmd+Comma"],
  "app.resourceMonitor": ["Cmd+Alt+U"],
  // ⌥⌘Q is the app menu's, like ⌘Q: macOS menus take their keys before the page.
  "app.quitKeepingTerminals": [],
  "app.quitEndingTerminals": [],
  "app.restart": [],
  ...Object.fromEntries(THEME_PREFERENCES.map((theme) => [`theme.${theme}`, []])),
});

export const TEMPLATES: Record<TemplateName, BindingTemplate> = { loxel: LOXEL_DEFAULT_TEMPLATE };

export const TEMPLATE_LABELS: Record<TemplateName, string> = { loxel: "Loxel Default" };

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

/** Canonical display labels for non-modifier key names. Single source of truth. */
export const KEY_LABELS: Record<string, string> = {
  Backtick: "`",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Plus: "+",
  Space: "Space",
  Tab: "Tab",
  Escape: "Esc",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Enter: "⏎",
  Backspace: "⌫",
  Delete: "⌦",
};

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

/**
 * Whether two actions can't hold these bindings together: the bindings overlap (equal, or one is a
 * chord prefix of the other), unless they are equal and the actions may share a key.
 */
export function bindingsConflict(
  actionA: ActionId,
  bindingA: KeyBinding,
  actionB: ActionId,
  bindingB: KeyBinding,
): boolean {
  if (!bindingsOverlap(bindingA, bindingB)) return false;
  return bindingA !== bindingB || !canShareBinding(actionA, actionB);
}

/**
 * Validate that a binding template has no ambiguous bindings: no binding is used twice (except by
 * actions that may share a key) and no binding is a chord prefix of another.
 * Called at module load time for built-in templates and from tests for CI coverage.
 */
export function validateBindings(template: BindingTemplate): void {
  const seen: { binding: KeyBinding; actionId: ActionId }[] = [];
  for (const [actionId, bindings] of Object.entries(template) as [
    ActionId,
    readonly KeyBinding[],
  ][]) {
    for (const binding of bindings) {
      const existing = seen.find((s) => bindingsConflict(s.actionId, s.binding, actionId, binding));
      if (existing) {
        throw new Error(
          `Keybinding conflict: "${binding}" (${actionId}) overlaps "${existing.binding}" (${existing.actionId})`,
        );
      }
      seen.push({ binding, actionId });
    }
  }
}

/** Validate that a template covers all actions from the registry. */
export function validateCoverage(template: BindingTemplate): string[] {
  const covered = new Set(Object.keys(template));
  return ACTIONS.filter((a) => !covered.has(a.id)).map((a) => a.id);
}

// Module-level validation — a duplicate in a built-in template is a programmer error.
// The test suite (keybinding-validation.test.ts) also provides a CI gate.
for (const [, template] of Object.entries(TEMPLATES)) {
  validateBindings(template);
}
