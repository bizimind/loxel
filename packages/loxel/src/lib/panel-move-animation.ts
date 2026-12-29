/**
 * A center panel's move (Ctrl+Cmd+arrows), animated. Every panel's content is laid over its slot
 * from a layer apart from dockview (panel-content-layer.tsx; browser pages from the page pool), so
 * dockview moving a panel moves only its empty slot: each shown content host is animated from the
 * box it had to the one its slot lands in, by its real position and size, so it lays out live at
 * each size. Once the animation ends the host's anchor holds it there. The moved panel's content
 * slides above the others, and its tab from where it was to its new tab row.
 */
import type { IDockviewPanel } from "dockview-react";

import { PANEL_OWNER_ATTR } from "./focus-targets";

/** The move's length and easing. */
const MOVE = { duration: 280, easing: "cubic-bezier(0.2, 0, 0, 1)" } as const;

/** The panel's tab as its tab row shows it. */
function tabOf(panel: IDockviewPanel): HTMLElement | null {
  return panel.view.tab.element.closest<HTMLElement>(".dv-tab");
}

/** The shown content hosts, by the id of the panel each one is. */
function shownHosts(): Map<string, HTMLElement> {
  const hosts = new Map<string, HTMLElement>();
  for (const host of document.querySelectorAll<HTMLElement>(`[${PANEL_OWNER_ATTR}]`)) {
    const id = host.getAttribute(PANEL_OWNER_ATTR);
    if (id && host.checkVisibility({ visibilityProperty: true })) hosts.set(id, host);
  }
  return hosts;
}

function sameBox(a: DOMRect, b: DOMRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function box(rect: DOMRect): Keyframe {
  return {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  };
}

/**
 * Run `move`, which puts `panel` in another place of the editor area, with the panels' content
 * moving to where it lands. Runs it plainly when the user asked for reduced motion.
 */
export function movePanelAnimated(panel: IDockviewPanel, move: () => void): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    move();
    return;
  }
  const before = new Map([...shownHosts()].map(([id, host]) => [id, host.getBoundingClientRect()]));
  const tabBefore = tabOf(panel)?.getBoundingClientRect();
  move();

  for (const [id, host] of shownHosts()) {
    const from = before.get(id);
    const to = host.getBoundingClientRect();
    if (!from || sameBox(from, to)) continue;
    // The moved panel's content slides above the others
    const lift = id === panel.id ? { zIndex: 1 } : {};
    host.animate(
      [
        { ...box(from), ...lift },
        { ...box(to), ...lift },
      ],
      MOVE,
    );
  }
  const tab = tabOf(panel);
  if (tab && tabBefore) {
    const now = tab.getBoundingClientRect();
    tab.animate(
      [{ translate: `${tabBefore.x - now.x}px ${tabBefore.y - now.y}px` }, { translate: "0 0" }],
      MOVE,
    );
  }
}
