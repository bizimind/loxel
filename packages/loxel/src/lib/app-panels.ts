/**
 * Opening the app panels (store/app-panels.ts), whichever way each one opens: its toolbar button,
 * its shortcut and the header toggle between its popover or dialog and its panel mode all come
 * here, and move keyboard focus with the panel as the tool panels' toggles do.
 */
import { type AppPanelId, opensAsPanel, useAppPanelsStore } from "@/store/app-panels";
import { useResourceMonitorStore } from "@/store/resource-monitor";
import { useSettingsStore } from "@/store/settings-store";
import { getToolbarItemZone } from "@/store/tools-bar";
import { useUIStore } from "@/store/ui";
import { useWorktreeStore } from "@/store/worktrees";

import { requestPanelFocus } from "./panel-focus";

/** On the element holding an app panel's content in the column; the value is its id. */
export const APP_PANEL_ATTR = "data-app-panel";

/** Props for an app panel's content element. */
export function appPanelProps(id: AppPanelId) {
  return { [APP_PANEL_ATTR]: id };
}

/**
 * Props for an app-wide button in its panel mode: pressed while the column shows its panel, which
 * the toolbar's app panel pill marks (`data-app-panel-toggle`, index.css).
 */
export function appPanelToggleProps(pressed: boolean) {
  return { "data-app-panel-toggle": "", "aria-pressed": pressed };
}

/** The element holding `id`'s content, while the column shows it. */
export function appPanelElement(id: AppPanelId): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[${APP_PANEL_ATTR}="${id}"]`);
}

/**
 * The side of the window the column shows `id` on: the side of the toolbar holding its button, or
 * the right where the window has no toolbars of its own (Home).
 */
export function appPanelSide(id: AppPanelId): "left" | "right" {
  if (useWorktreeStore.getState().activeWorktree === null) return "right";
  return getToolbarItemZone(id) === "left" ? "left" : "right";
}

/** Run after React commits and lays out the change that preceded this call. */
function afterLayout(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

/**
 * Show `id` in the column, with keyboard focus in it (`visible`: shown as focused, for the
 * keyboard).
 */
export function showAppPanel(id: AppPanelId, { visible = true }: { visible?: boolean } = {}): void {
  useAppPanelsStore.getState().setOpen(id);
  afterLayout(() => {
    const content = appPanelElement(id);
    if (content) requestPanelFocus(id, content, { visible });
  });
}

/**
 * Close the column. Focus in it goes back to the editor area (`onFocusLeft`), as does focus left on
 * the button clicked to close it (`fromPointer`), as a tool panel's toggle does.
 */
export function hideAppPanel(
  onFocusLeft?: () => void,
  { fromPointer = false }: { fromPointer?: boolean } = {},
): void {
  const { open, setOpen } = useAppPanelsStore.getState();
  const hadFocus = open !== null && !!appPanelElement(open)?.contains(document.activeElement);
  setOpen(null);
  if (hadFocus || fromPointer) onFocusLeft?.();
}

/** Show `id` in the column, or close it if it shows `id`. */
export function toggleAppPanel(
  id: AppPanelId,
  { fromPointer = false, onFocusLeft }: { fromPointer?: boolean; onFocusLeft?: () => void } = {},
): void {
  if (useAppPanelsStore.getState().open === id) hideAppPanel(onFocusLeft, { fromPointer });
  else showAppPanel(id, { visible: !fromPointer });
}

/** Whether `id`'s popover or dialog is open. */
export function isAppItemDialogOpen(id: AppPanelId): boolean {
  switch (id) {
    case "settings":
      return useSettingsStore.getState().isOpen;
    case "resourceMonitor":
      return useResourceMonitorStore.getState().isOpen;
    case "notifications":
      // The bell's popover keeps its open state itself.
      return false;
    default: {
      const exhaustive: never = id;
      throw new Error(`Unknown app panel: ${String(exhaustive)}`);
    }
  }
}

/** Open (or, for the bell, toggle) `id`'s popover or dialog. */
function openAppItemDialog(id: AppPanelId): void {
  switch (id) {
    case "settings":
      useSettingsStore.getState().openSettings();
      return;
    case "resourceMonitor":
      useResourceMonitorStore.getState().open();
      return;
    case "notifications":
      useUIStore.getState().toggleNotificationsPopover();
      return;
    default: {
      const exhaustive: never = id;
      throw new Error(`Unknown app panel: ${String(exhaustive)}`);
    }
  }
}

function closeAppItemDialog(id: AppPanelId): void {
  if (id === "settings") useSettingsStore.getState().closeSettings();
  else if (id === "resourceMonitor") useResourceMonitorStore.getState().close();
}

/**
 * What `id`'s button and shortcut do: in its panel mode toggle it in the column, otherwise open its
 * popover or dialog.
 */
export function openAppItem(
  id: AppPanelId,
  options: { fromPointer?: boolean; onFocusLeft?: () => void } = {},
): void {
  if (opensAsPanel(id)) toggleAppPanel(id, options);
  else openAppItemDialog(id);
}

/**
 * Switch how `id` opens, carrying it over: to its panel mode the popover or dialog closes and the
 * panel opens, focused; back, the panel closes and the popover or dialog opens.
 */
export function switchAppPanelMode(id: AppPanelId, mode: "popover" | "panel"): void {
  const store = useAppPanelsStore.getState();
  store.setMode(id, mode);
  if (mode === "panel") {
    closeAppItemDialog(id);
    showAppPanel(id);
    return;
  }
  if (store.open === id) store.setOpen(null);
  openAppItemDialog(id);
}
