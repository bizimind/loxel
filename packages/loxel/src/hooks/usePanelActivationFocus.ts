import type { DockviewPanelApi } from "dockview-react";
import { useEffect } from "react";

import { isPanelFocusHeld } from "@/lib/focus-hold";
import { registerPanelFocus } from "@/lib/panel-focus";

/** Whether the panel is activated: the active tab in its group, in the active group. */
export function isActivatedPanel(api: DockviewPanelApi): boolean {
  return api.isActive && api.isGroupActive;
}

/**
 * Whether the panel may move DOM focus into itself, e.g. once its widget has mounted: only while it
 * is activated, and not when it was shown without focus (`lib/focus-hold.ts`).
 */
export function mayTakeFocus(api: DockviewPanelApi): boolean {
  return isActivatedPanel(api) && !isPanelFocusHeld();
}

/**
 * Delegate panel activation to an underlying widget.
 *
 * "Activated" here means: this panel is the active tab in its group AND the
 * group is the active group of its dockview. We can't rely on
 * `onDidFocusChange` because `api.setActive()` (invoked from our keyboard
 * navigation) does NOT move native DOM focus — it only toggles
 * `dv-active-group` and fires the active-change events. So we listen to both
 * `onDidActiveChange` (panel-within-group) and `onDidActiveGroupChange`
 * (group-within-dockview) and fire the widget focus whenever both flip true.
 *
 * Safe from feedback loops: calling `widget.focus()` inside the handler sets
 * native DOM focus on a descendant, which doesn't re-fire active-change events
 * (those are driven by dockview's explicit setActive calls, not DOM focus).
 *
 * Nothing is focused while focus is held (`mayTakeFocus`).
 *
 * The focus function is also registered for keyboard focus navigation, which re-focuses an
 * already-active panel without any activation event (see `lib/panel-focus.ts`).
 *
 * @param api    The dockview panel API from `IDockviewPanelProps`, or null while the panel's
 *               content runs without one (a browser page in the background); nothing happens then.
 * @param focus  Called when the panel becomes the active-and-focused panel.
 *               Use a stable reference (e.g. `useCallback`) — the hook
 *               resubscribes when it changes.
 */
export function usePanelActivationFocus(api: DockviewPanelApi | null, focus: () => void): void {
  useEffect(() => {
    if (!api) return;
    const tryFocus = () => {
      if (!mayTakeFocus(api)) return;
      requestAnimationFrame(() => {
        if (api.isGroupActive && !isPanelFocusHeld()) focus();
      });
    };
    const a = api.onDidActiveChange(tryFocus);
    const g = api.onDidActiveGroupChange(tryFocus);
    // After a moveTo(), dockview's panel-level isActive can be stale: the
    // move fires _onDidActiveChange({isActive:false}) before the destination
    // group is activated, and the subsequent group activation is suppressed
    // by the dedup logic in setupGroupEventListeners. Schedule a delayed
    // focus so the move transaction settles before we check isGroupActive,
    // reading the group's active tab rather than the possibly stale isActive:
    // a tab moved in the background (`loxel --no-focus`) must not take focus.
    const m = api.onDidGroupChange(() => {
      requestAnimationFrame(() => {
        if (api.isGroupActive && api.group.activePanel?.id === api.id) {
          requestAnimationFrame(() => {
            if (!isPanelFocusHeld()) focus();
          });
        }
      });
    });
    // Fire once on mount in case the panel is already the active-and-focused
    // one (e.g. on initial layout restore).
    tryFocus();
    const unregister = registerPanelFocus(api.id, () => {
      focus();
      return true;
    });
    return () => {
      unregister();
      a.dispose();
      g.dispose();
      m.dispose();
    };
  }, [api, focus]);
}
