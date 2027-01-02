import type { DockviewPanelApi } from "dockview-react";
import { useEffect } from "react";

import { registerPanelFocus } from "@/lib/panel-focus";

/**
 * Whether the panel is activated: the active tab in its group, in the active group of its layout.
 */
export function isActivatedPanel(api: DockviewPanelApi): boolean {
  return api.isActive && api.isGroupActive;
}

/**
 * Register how keyboard focus goes into this panel's widget, for when the panel is asked to take
 * focus (`requestPanelFocus` in lib/panel-focus.ts: activating the panel, keyboard navigation, a
 * worktree switch). The panel never takes focus by itself; a widget that loads asynchronously calls
 * `notifyPanelReady` once it can, which completes a request still waiting for it.
 *
 * @param api    The dockview panel API from `IDockviewPanelProps`, or null while the panel's
 *               content runs without one (a browser page in the background); nothing happens then.
 * @param focus  Focuses the widget, or returns "soon" to be asked again (see lib/panel-focus.ts).
 *               Use a stable reference (e.g. `useCallback`).
 */
export function usePanelFocusHandler(
  api: DockviewPanelApi | null,
  focus: () => void | "soon",
): void {
  useEffect(() => {
    if (!api) return;
    return registerPanelFocus(api.id, () => focus() ?? true);
  }, [api, focus]);
}
