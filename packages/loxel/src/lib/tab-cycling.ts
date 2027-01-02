/**
 * Going through the center's tabs with the keyboard (`panel.next` and `panel.prev`). A terminal that
 * was hidden for long has nothing to show until its host sends it, so the ones next in line get
 * ready as soon as the keys held down could be the start of such a shortcut.
 */
import type { IDockviewPanel } from "dockview-react";

import { getBindingSteps } from "@/store/keybindings/key-combo";
import { getBindingsForAction, useKeybindingStore } from "@/store/keybindings/keybinding-store";
import { getCenterApi } from "@/store/tools-bar";
import { terminalRenderer } from "@/terminal-renderer/renderer-client";

const CYCLE_ACTIONS = ["panel.next", "panel.prev"] as const;
export type CycleAction = (typeof CYCLE_ACTIONS)[number];

/** The tab that an action goes to. */
export function adjacentTab(action: CycleAction): IDockviewPanel | undefined {
  const api = getCenterApi();
  if (!api) return undefined;
  // Stay in a maximized group: leaving it for another group's tab would restore the layout.
  const panels = api.hasMaximizedGroup() ? (api.activeGroup?.panels ?? []) : api.panels;
  if (panels.length === 0) return undefined;
  const active = panels.findIndex((panel) => panel.api.isActive);
  const step = action === "panel.next" ? 1 : -1;
  return panels[(active + step + panels.length) % panels.length];
}

/** Have the terminals next in line ready. `held` is the modifiers held now, as in a binding. */
export function warmAdjacentTabs(held: string): void {
  const bindings = useKeybindingStore.getState();
  for (const action of CYCLE_ACTIONS) {
    const isStarted = getBindingsForAction(bindings, action).some((binding) => {
      const [first = ""] = getBindingSteps(binding);
      return first.slice(0, first.lastIndexOf("+")) === held;
    });
    const next = isStarted ? adjacentTab(action) : undefined;
    if (next) terminalRenderer.warm(next.id);
  }
}
