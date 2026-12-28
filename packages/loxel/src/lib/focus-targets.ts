/**
 * DOM markers for keyboard focus navigation (`lib/focus-navigation.ts`). Kept free of store
 * imports so any component can mark itself without pulling in the navigation logic.
 */

import type { PanelId } from "@/store/panel-config";

/** Marks a focus area container: the worktree sidebar, a side tool bar, or the center. */
export const FOCUS_AREA_ATTR = "data-focus-area";
export type FocusAreaName = "worktrees" | "left-bar" | "right-bar" | "center";

/** Marks a tool bar icon button; the value is its PanelId. */
export const TOOLBAR_PANEL_ATTR = "data-toolbar-panel";

/** Marks a keyboard-navigable worktree sidebar entry; the value is its path. */
export const SIDEBAR_ENTRY_ATTR = "data-sidebar-entry";

/**
 * Marks what a panel shows outside its own content element (a browser page, laid over the layout);
 * the value is the panel's id. Focus there is the panel's (`lib/panel-focus.ts`).
 */
export const PANEL_OWNER_ATTR = "data-panel-owner";

/** Marks the element inside a panel that should receive focus when the panel is navigated to. */
export const PANEL_AUTOFOCUS_ATTR = "data-panel-autofocus";

/**
 * Marks a panel's header. A panel landed on takes focus in its content, never on a header control
 * (`lib/panel-focus.ts`).
 */
export const PANEL_HEADER_ATTR = "data-panel-header";

/** Props for a panel's header. */
export function panelHeaderProps() {
  return { [PANEL_HEADER_ATTR]: "" };
}

/** Props for a focus area container element. */
export function focusAreaProps(name: FocusAreaName) {
  return { [FOCUS_AREA_ATTR]: name };
}

/** Props for a tool bar icon button. */
export function toolbarPanelProps(panelId: PanelId) {
  return { [TOOLBAR_PANEL_ATTR]: panelId };
}

/**
 * Props for the element that should take focus when keyboard navigation lands on a panel that
 * registered no focus handler (see `lib/panel-focus.ts`); otherwise its first tabbable element
 * outside its header is focused, or the panel itself.
 */
export function panelAutofocusProps() {
  return { [PANEL_AUTOFOCUS_ATTR]: "" };
}

/**
 * Props for a keyboard-navigable worktree sidebar entry: a worktree or project root, by its
 * `WorktreeRefKey`, or another row by an id of its own.
 */
export function sidebarEntryProps(id: string) {
  return { [SIDEBAR_ENTRY_ATTR]: id };
}

/**
 * Whether keyboard focus is in the center panels (an editor, terminal, webview, …) or nowhere in
 * particular. Context check for actions that only apply outside the center.
 */
export function isFocusInCenter(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return true;
  return active.closest(`[${FOCUS_AREA_ATTR}="center"]`) !== null;
}
