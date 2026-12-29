/**
 * A center panel's move (Ctrl+Cmd+arrows), animated. Every panel's content is laid over its slot
 * from a layer apart from dockview (panel-content-layer.tsx; browser pages from the page pool), so
 * dockview moving a panel moves only its empty slot. Each group's card and each shown content host
 * is animated from the box it had to the one it lands in, by its real position and size, so it
 * lays out live at each size. A group the move creates opens out of the one the panel left, and
 * content newly shown in a group starts where that group was. Content the move hides (a group's
 * old active tab) stays under the moved panel until it lands. The moved tab flies, with its
 * underline, from where it was to its new tab row as a copy in the top layer, over everything,
 * while the real one waits hidden in its place. Once the animations end the anchors hold each host.
 */
import type { DockviewApi, IDockviewPanel } from "dockview-react";
import { flushSync } from "react-dom";

import { FOCUS_AREA_ATTR, PANEL_OWNER_ATTR } from "@/lib/focus-targets";

import { cardOf, HOST_HIDDEN_ATTR } from "./panel-content-layer";

/** The move's length and easing. */
const MOVE = { duration: 280, easing: "cubic-bezier(0.2, 0, 0, 1)" } as const;

/** On the root while a move runs: the split containers let a group show outside its place. */
const MOVING_ATTR = "data-panel-moving";
/** On the group the panel lands in: above the other groups. */
const ARRIVING_ATTR = "data-panel-arriving";
/** On the moved tab, hidden while its copy flies to it. */
const LANDING_ATTR = "data-tab-landing";
/** On a host the move hid, shown until the move ends. */
const LINGER_ATTR = "data-lingering";

/** The run in progress: its flying tab, and a function that ends it at once. */
let running: { flyer: HTMLElement | null; end: () => void } | undefined;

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

/** The box `inner` would have in `outerTo`, at the insets it has in `outerFrom`. */
function insetIn(outerFrom: DOMRect, inner: DOMRect, outerTo: DOMRect): DOMRect {
  return new DOMRect(
    outerTo.x + inner.x - outerFrom.x,
    outerTo.y + inner.y - outerFrom.y,
    outerTo.width - (outerFrom.width - inner.width),
    outerTo.height - (outerFrom.height - inner.height),
  );
}

/** The panel's tab as its tab row shows it. */
function tabOf(panel: IDockviewPanel): HTMLElement | null {
  return panel.view.tab.element.closest<HTMLElement>(".dv-tab");
}

/** The content hosts, by the id of the panel each one is. */
function hosts(): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>();
  for (const host of document.querySelectorAll<HTMLElement>(`[${PANEL_OWNER_ATTR}]`)) {
    const id = host.getAttribute(PANEL_OWNER_ATTR);
    if (id) found.set(id, host);
  }
  return found;
}

function shown(host: HTMLElement): boolean {
  return host.checkVisibility({ visibilityProperty: true });
}

/** Each group's element, by the id of each panel in it. */
function groupElements(api: DockviewApi): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>();
  for (const group of api.groups) {
    for (const panel of group.panels) found.set(panel.id, group.element);
  }
  return found;
}

/**
 * A copy of `tab`, with an underline of its own, in the top layer, inside shallow copies of its
 * ancestors: they add no boxes (`display: contents`), only the classes and attributes the tab's
 * rules match by, so the same rules style it as the active tab of the active group. Returns the
 * layer and the copy of the tab.
 */
function copyTab(tab: HTMLElement): [HTMLElement, HTMLElement] {
  const layer = document.createElement("div");
  layer.className = "moving-tab-layer";
  layer.popover = "manual";
  layer.inert = true;
  const frames = new Map<Element, HTMLElement>();
  const frameOf = (element: Element | null): HTMLElement => {
    if (!element || element === document.body) return layer;
    const known = frames.get(element);
    if (known) return known;
    const frame = element.cloneNode(false) as HTMLElement;
    frame.classList.add("moving-tab-frame");
    frameOf(element.parentElement).append(frame);
    frames.set(element, frame);
    return frame;
  };
  const flyer = tab.cloneNode(true) as HTMLElement;
  flyer.classList.add("moving-tab", "dv-active-tab");
  frameOf(tab.parentElement).append(flyer);
  const underline = document.createElement("div");
  underline.className = "active-tab-indicator";
  frameOf(tab.closest(".dv-tabs-and-actions-container")).append(underline);
  frameOf(tab.closest(".dv-groupview")).classList.add("dv-active-group");
  // Nothing in the copy is a panel, a focus area or a target
  for (const element of [layer, ...layer.querySelectorAll("*")]) {
    for (const attr of ["id", "tabindex", PANEL_OWNER_ATTR, FOCUS_AREA_ATTR]) {
      element.removeAttribute(attr);
    }
  }
  document.body.append(layer);
  layer.showPopover();
  return [layer, flyer];
}

/**
 * Run `move`, which puts `panel` in another place of `api`'s editor area, with the layout
 * animating to where it lands. Runs it plainly when the user asked for reduced motion.
 */
export function movePanelAnimated(api: DockviewApi, panel: IDockviewPanel, move: () => void): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    running?.end();
    move();
    return;
  }
  // Measured mid-flight when a move is still running, so this one carries on from there
  const groupsBefore = new Map(
    api.groups.map((g) => [g.element, g.element.getBoundingClientRect()]),
  );
  const groupOfBefore = groupElements(api);
  const hostsBefore = new Map<string, DOMRect>();
  for (const [id, host] of hosts()) {
    if (shown(host)) hostsBefore.set(id, host.getBoundingClientRect());
  }
  const source = groupsBefore.get(panel.group.element);
  const tabBefore = (running?.flyer ?? tabOf(panel))?.getBoundingClientRect();
  running?.end();

  // With the hosts it shows and hides updated, to measure them
  flushSync(move);

  // Measure where everything lands before animating any of it
  const groupOf = groupElements(api);
  const groupMoves: [HTMLElement, DOMRect, DOMRect][] = [];
  for (const { element } of api.groups) {
    const from = groupsBefore.get(element) ?? source;
    if (from) groupMoves.push([element, from, element.getBoundingClientRect()]);
  }
  const hostMoves: [HTMLElement, DOMRect, DOMRect, string][] = [];
  const lingering: HTMLElement[] = [];
  for (const [id, host] of hosts()) {
    const before = hostsBefore.get(id);
    const group = groupOf.get(id);
    const card = group && cardOf(group);
    // Where it lands is its group's card: a page's host is anchored to it only once the page pool
    // catches up, a frame later, and until then to a card that may be gone (top left)
    if (card && api.getPanel(id)?.api.isVisible) {
      const to = card.getBoundingClientRect();
      // Newly shown: from where its group was, at the insets it has there
      const groupFrom = group && (groupsBefore.get(group) ?? source);
      const from =
        before ?? (group && groupFrom && insetIn(group.getBoundingClientRect(), to, groupFrom));
      if (from) hostMoves.push([host, from, to, id]);
      continue;
    }
    // Hidden by the move (its tab is no longer its group's active one): it stays, following its group
    const oldGroup = groupOfBefore.get(id);
    const oldGroupBox = oldGroup && groupsBefore.get(oldGroup);
    // (Pages are hidden by the page pool, which keeps them laid out; they don't stay.)
    if (!before || !oldGroup?.isConnected || !oldGroupBox || !host.hasAttribute(HOST_HIDDEN_ATTR)) {
      continue;
    }
    lingering.push(host);
    hostMoves.push([
      host,
      before,
      insetIn(oldGroupBox, before, oldGroup.getBoundingClientRect()),
      id,
    ]);
  }
  const tab = tabOf(panel);
  const tabTo = tab?.getBoundingClientRect();

  const root = document.documentElement;
  const arriving = panel.group.element;
  root.setAttribute(MOVING_ATTR, "");
  arriving.setAttribute(ARRIVING_ATTR, "");
  for (const host of lingering) host.setAttribute(LINGER_ATTR, "");

  const animations: Animation[] = [];
  for (const [group, from, to] of groupMoves) {
    if (sameBox(from, to)) continue;
    // Groups are laid out relatively in their view: offset from where they are
    animations.push(
      group.animate(
        [
          {
            left: `${from.x - to.x}px`,
            top: `${from.y - to.y}px`,
            width: `${from.width}px`,
            height: `${from.height}px`,
          },
          { left: "0px", top: "0px", width: `${to.width}px`, height: `${to.height}px` },
        ],
        MOVE,
      ),
    );
  }
  for (const [host, from, to, id] of hostMoves) {
    // A host the move hid has no slot to anchor it: the animation holds its box even when still
    if (sameBox(from, to) && !lingering.includes(host)) continue;
    // The moved panel's content slides above the others
    const lift = id === panel.id ? { zIndex: 1 } : {};
    animations.push(
      host.animate(
        [
          { ...box(from), ...lift },
          { ...box(to), ...lift },
        ],
        MOVE,
      ),
    );
  }
  let flight: [HTMLElement, HTMLElement] | undefined;
  if (tab && tabBefore && tabTo && !sameBox(tabBefore, tabTo)) {
    flight = copyTab(tab);
    tab.setAttribute(LANDING_ATTR, "");
    animations.push(flight[1].animate([box(tabBefore), box(tabTo)], MOVE));
  }

  const end = () => {
    if (running?.end !== end) return;
    running = undefined;
    for (const animation of animations) animation.cancel();
    flight?.[0].remove();
    tab?.removeAttribute(LANDING_ATTR);
    for (const host of lingering) host.removeAttribute(LINGER_ATTR);
    arriving.removeAttribute(ARRIVING_ATTR);
    root.removeAttribute(MOVING_ATTR);
  };
  running = { flyer: flight?.[1] ?? null, end };
  void Promise.allSettled(animations.map((a) => a.finished)).then(end);
}
