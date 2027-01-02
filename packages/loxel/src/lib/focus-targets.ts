/**
 * DOM markers for keyboard focus navigation (`lib/focus-navigation.ts`). Kept free of store
 * imports so any component can mark itself without pulling in the navigation logic.
 */

import type { DockviewApi, IDockviewPanel } from "dockview-react";

import type { PanelId } from "@/store/panel-config";

/**
 * Marks a focus area container: the worktree sidebar, a side tool bar (the left zone's notch, the
 * right bar), the bottom zone's toggles in the status bar, or the center.
 */
export const FOCUS_AREA_ATTR = "data-focus-area";
export type FocusAreaName = "worktrees" | "left-bar" | "right-bar" | "bottom-bar" | "center";

/** Marks a tool bar icon button; the value is its PanelId. */
export const TOOLBAR_PANEL_ATTR = "data-toolbar-panel";

/**
 * Marks every button of a tool bar keyboard navigation walks and moves (⌃⌘ arrows): panel toggles
 * and the app-wide buttons; the value is the item's id (a PanelId, `notifications`, `settings`).
 */
export const TOOLBAR_ITEM_ATTR = "data-toolbar-item";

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
 * Marks a panel's header (PanelHeader.tsx). A panel landed on takes focus in its content, never on a
 * header control (`lib/panel-focus.ts`).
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
  return { [TOOLBAR_PANEL_ATTR]: panelId, [TOOLBAR_ITEM_ATTR]: panelId };
}

/** Props for another button of a tool bar (notifications, settings), so navigation walks it too. */
export function toolbarItemProps(id: string) {
  return { [TOOLBAR_ITEM_ATTR]: id };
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

/** The element a panel's content is in outside its own content element, if any. */
export function panelHost(panelId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${PANEL_OWNER_ATTR}="${CSS.escape(panelId)}"]`);
}

/**
 * The center panel holding DOM focus: the one whose content it is in (laid outside its group,
 * panel-content-layer.tsx), or the shown one of the group whose tab row it is in.
 */
export function panelHoldingFocus(api: DockviewApi): IDockviewPanel | undefined {
  const focused = document.activeElement;
  if (!focused) return undefined;
  const owner = focused.closest(`[${PANEL_OWNER_ATTR}]`)?.getAttribute(PANEL_OWNER_ATTR);
  if (owner) return api.getPanel(owner);
  return api.groups.find((group) => group.element.contains(focused))?.activePanel;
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
