/**
 * The editor area's layout changes, animated: a panel moved (with the keyboard, by dragging its tab
 * or its group, or by `loxel`), a panel added (a new split), a group closed with its last tab, and a
 * group maximized or restored. Every panel's content is laid over
 * its group's card from a layer apart from dockview (panel-content-layer.tsx; browser pages from
 * the page pool), so dockview changing the layout moves only the cards. Around each change
 * (dockview's `onWillMutateLayout` / `onDidMutateLayout`) every group's card and every shown
 * content host is animated from the box it had to the one it lands in, by its real position and
 * size, so it lays out live at each size. A group the change creates opens out of the one the panel
 * left (for a new panel, the active one), and content newly shown in a group starts where that
 * group was. Content the change hides (a group's old active tab) stays under the moved panel until
 * it lands. Groups a maximize hides go at once, and a maximized group grows over where they were;
 * a restored one shrinks back over the groups it shows, whose content comes once it is off them. A moved tab flies, with its underline, from where it was (or where it was dropped) to
 * its new tab row as a copy in the top layer, over everything, while the real one waits hidden in
 * its place. Once the animations end the anchors hold each host.
 */
import type { DockviewApi, IDockviewPanel } from "dockview-react";

import { FOCUS_AREA_ATTR, PANEL_OWNER_ATTR } from "@/lib/focus-targets";

import { cardOf, HOST_HIDDEN_ATTR } from "./panel-content-layer";

/** The animation's length and easing. */
const MOVE = { duration: 180, easing: "cubic-bezier(0.2, 0, 0, 1)" } as const;

/** On the root while a change animates: the split containers let a group show outside its place. */
const MOVING_ATTR = "data-panel-moving";
/** On the group the panel lands in: above the other groups. */
const ARRIVING_ATTR = "data-panel-arriving";
/** On the moved tab, hidden while its copy flies to it. */
const LANDING_ATTR = "data-tab-landing";
/** On a host the change hid, shown until the animation ends. */
const LINGER_ATTR = "data-lingering";
/** On a host a restore shows, hidden until the restored group has shrunk back over its card. */
const HELD_ATTR = "data-held";

/** The animation running: the panel whose tab flies, its copy, and a function that ends it now. */
let running:
  | { panelId: string | undefined; flyer: HTMLElement | null; end: () => void }
  | undefined;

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

/** The layout as a change starts, measured mid-flight when one is still running. */
interface Before {
  groups: Map<HTMLElement, DOMRect>;
  groupOf: Map<string, HTMLElement>;
  hosts: Map<string, DOMRect>;
  tabs: Map<string, DOMRect>;
  activeGroup: HTMLElement | undefined;
}

function measure(api: DockviewApi): Before {
  const hostsBefore = new Map<string, DOMRect>();
  for (const [id, host] of hosts()) {
    if (shown(host)) hostsBefore.set(id, host.getBoundingClientRect());
  }
  const tabs = new Map<string, DOMRect>();
  for (const panel of api.panels) {
    const tab = running?.panelId === panel.id ? running.flyer : tabOf(panel);
    if (tab) tabs.set(panel.id, tab.getBoundingClientRect());
  }
  return {
    groups: new Map(api.groups.map((g) => [g.element, g.element.getBoundingClientRect()])),
    groupOf: groupElements(api),
    hosts: hostsBefore,
    tabs,
    activeGroup: api.activeGroup?.element,
  };
}

/** The layout changes animated (dockview's mutation kinds). */
type AnimatedChange = "move" | "add" | "remove" | "maximize";
const ANIMATED_CHANGES: ReadonlySet<string> = new Set<AnimatedChange>([
  "move",
  "add",
  "remove",
  "maximize",
]);

function isAnimated(kind: string): kind is AnimatedChange {
  return ANIMATED_CHANGES.has(kind);
}

/**
 * Animate `api`'s layout changes, unless the user asked for reduced motion. Returns a stop
 * function.
 */
export function animateLayoutChanges(api: DockviewApi): () => void {
  // The layout from before the changes still to animate. Changes made together (a restore and the
  // move after it, in one key press) animate as one, from where the first started.
  let pending: (Before & { kind: AnimatedChange }) | null = null;
  // Where a dragged tab was dropped, for the drop's change
  let dropPoint: { x: number; y: number } | null = null;
  const subscriptions = [
    api.onWillDrop(({ nativeEvent }) => {
      dropPoint = { x: nativeEvent.clientX, y: nativeEvent.clientY };
      // The drop's change starts in the same task: forgotten after it
      setTimeout(() => (dropPoint = null));
    }),
    api.onWillMutateLayout(({ kind }) => {
      if (!isAnimated(kind) || pending) return;
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      pending = { ...measure(api), kind };
      const point = dropPoint;
      // Mid-flight, measured above: the next animation carries on from there
      running?.end();
      // Once the changes are done, and React has drawn what they show: a new panel's host, when it
      // was added in `flushSync` (panel-creators.ts)
      queueMicrotask(() => {
        const from = pending;
        pending = null;
        if (from) animate(api, from, point);
      });
    }),
    api.onDidMutateLayout(({ kind }) => {
      // Animated as the last of the changes made together
      if (pending && isAnimated(kind)) pending.kind = kind;
    }),
  ];
  return () => {
    for (const subscription of subscriptions) subscription.dispose();
    running?.end();
  };
}

/** Whether a box is laid out: a group a maximize hides has none. */
function hasSize(rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

function animate(
  api: DockviewApi,
  from: Before & { kind: AnimatedChange },
  dropPoint: { x: number; y: number } | null,
): void {
  running?.end();
  const maximizing = from.kind === "maximize";
  // The panel the change is about: the one moved to another group (dragging a whole group onto
  // another moves several: none of them flies), or else the one added
  const moved = api.panels.filter((p) => {
    const group = from.groupOf.get(p.id);
    return group && group !== p.group.element;
  });
  const added = api.panels.find((p) => !from.groupOf.has(p.id));
  const panel = moved.length === 1 ? moved[0] : moved.length === 0 ? added : undefined;
  const sourceGroup = moved[0] ? from.groupOf.get(moved[0].id) : from.activeGroup;
  const source = sourceGroup && from.groups.get(sourceGroup);

  // Measure where everything lands before animating any of it
  const groupOf = groupElements(api);
  const groupMoves: [HTMLElement, DOMRect, DOMRect][] = [];
  for (const { element } of api.groups) {
    const was = from.groups.get(element) ?? source;
    const to = element.getBoundingClientRect();
    // One a maximize hides, or a restore shows, goes or comes in place
    if (was && hasSize(was) && hasSize(to)) groupMoves.push([element, was, to]);
  }
  const hostMoves: [HTMLElement, DOMRect, DOMRect, string][] = [];
  const lingering: HTMLElement[] = [];
  const held: HTMLElement[] = [];
  for (const [id, host] of hosts()) {
    const before = from.hosts.get(id);
    const group = groupOf.get(id);
    const card = group && cardOf(group);
    // Where it lands: its group's card, which every host is laid over
    if (card && api.getPanel(id)?.api.isVisible) {
      const to = card.getBoundingClientRect();
      // Newly shown: from where its group was, at the insets it has there
      const groupFrom = group && (from.groups.get(group) ?? source);
      const was =
        before ??
        (group && groupFrom && hasSize(groupFrom)
          ? insetIn(group.getBoundingClientRect(), to, groupFrom)
          : undefined);
      if (was) hostMoves.push([host, was, to, id]);
      // Its group a restore shows: its content comes once the restored group is off its card
      else if (maximizing && !before && groupFrom && !hasSize(groupFrom)) held.push(host);
      continue;
    }
    // Hidden by the change (its tab is no longer its group's active one): it stays, following its
    // group
    const oldGroup = from.groupOf.get(id);
    const oldGroupBox = oldGroup && from.groups.get(oldGroup);
    // (Pages are hidden by the page pool, which keeps them laid out; they don't stay. Nor do the
    // groups a maximize hides.)
    if (
      maximizing ||
      !before ||
      !oldGroup?.isConnected ||
      !oldGroupBox ||
      !host.hasAttribute(HOST_HIDDEN_ATTR)
    ) {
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
  // A moved tab flies from where it was, or where it was dropped
  const tab = panel && moved.length === 1 ? tabOf(panel) : null;
  const tabTo = tab?.getBoundingClientRect();
  const tabWas = panel && from.tabs.get(panel.id);
  const tabFrom =
    tabTo &&
    (dropPoint
      ? new DOMRect(
          dropPoint.x - tabTo.width / 2,
          dropPoint.y - tabTo.height / 2,
          tabTo.width,
          tabTo.height,
        )
      : tabWas);

  const root = document.documentElement;
  // Above the other groups: where the panel lands, or the group a maximize grows or a restore shrinks
  const arriving =
    panel?.group.element ??
    (maximizing ? groupMoves.find(([, was, to]) => !sameBox(was, to))?.[0] : undefined);
  root.setAttribute(MOVING_ATTR, "");
  arriving?.setAttribute(ARRIVING_ATTR, "");
  for (const host of lingering) host.setAttribute(LINGER_ATTR, "");
  for (const host of held) host.setAttribute(HELD_ATTR, "");

  const animations: Animation[] = [];
  for (const [group, was, to] of groupMoves) {
    if (sameBox(was, to)) continue;
    // Groups are laid out relatively in their view: offset from where they are
    animations.push(
      group.animate(
        [
          {
            left: `${was.x - to.x}px`,
            top: `${was.y - to.y}px`,
            width: `${was.width}px`,
            height: `${was.height}px`,
          },
          { left: "0px", top: "0px", width: `${to.width}px`, height: `${to.height}px` },
        ],
        MOVE,
      ),
    );
  }
  for (const [host, was, to, id] of hostMoves) {
    // A host the change hid has no card to anchor it: the animation holds its box even when still
    if (sameBox(was, to) && !lingering.includes(host)) continue;
    // The moved panel's content slides above the others, as does a maximized group's
    const lift = id === panel?.id || maximizing ? { zIndex: 1 } : {};
    animations.push(
      host.animate(
        [
          { ...box(was), ...lift },
          { ...box(to), ...lift },
        ],
        MOVE,
      ),
    );
  }
  let flight: [HTMLElement, HTMLElement] | undefined;
  if (tab && tabFrom && tabTo && !sameBox(tabFrom, tabTo)) {
    flight = copyTab(tab);
    tab.setAttribute(LANDING_ATTR, "");
    animations.push(flight[1].animate([box(tabFrom), box(tabTo)], MOVE));
  }

  // Each run cleans up after itself, once, whichever run comes next
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    if (running?.end === end) running = undefined;
    for (const animation of animations) animation.cancel();
    flight?.[0].remove();
    tab?.removeAttribute(LANDING_ATTR);
    for (const host of lingering) host.removeAttribute(LINGER_ATTR);
    for (const host of held) host.removeAttribute(HELD_ATTR);
    arriving?.removeAttribute(ARRIVING_ATTR);
    root.removeAttribute(MOVING_ATTR);
  };
  if (animations.length === 0) {
    end();
    return;
  }
  running = { panelId: flight ? panel?.id : undefined, flyer: flight?.[1] ?? null, end };
  void Promise.allSettled(animations.map((a) => a.finished)).then(end);
}
