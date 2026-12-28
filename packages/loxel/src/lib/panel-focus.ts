/**
 * Panels taking keyboard focus, on request only.
 *
 * DOM focus is the source of truth for where the user is. A panel never moves focus into itself
 * on its own (when it mounts, its layout is restored, or its widget loads); it is asked to:
 * `requestPanelFocus`, from activating it (a tab click, a new panel, keyboard navigation) or from a
 * worktree switch handing focus to the new editor area. Each panel registers how to focus its
 * widget (`registerPanelFocus`); a widget that loads asynchronously reports when it can take focus
 * (`notifyPanelReady`), which completes a request still waiting for it. Focus already inside the
 * panel is left where it is, and the user going anywhere else drops a waiting request, so a slow
 * widget never takes focus back from wherever they went meanwhile.
 */

import { focusWithin, holdsFocus } from "./dom-focus";
import { isPanelFocusHeld } from "./focus-hold";
import { PANEL_AUTOFOCUS_ATTR, PANEL_HEADER_ATTR, PANEL_OWNER_ATTR } from "./focus-targets";

/** Focuses the panel's widget; returns false when it had nothing to focus (e.g. still loading). */
type PanelFocusHandler = () => boolean;

const handlers = new Map<string, PanelFocusHandler>();

interface FocusRequest {
  panelId: string;
  /** The panel's content element, where focus waits while its widget can't take it yet. */
  content: HTMLElement | null;
  /** From keyboard navigation: focus shows as such (see `focusVisibly`). */
  visible: boolean;
  /** When it was made, so the input that made it doesn't count as input elsewhere. */
  madeAt: number;
}

/** The request still waiting for its panel's widget, if any. One at a time: the latest wins. */
let pending: FocusRequest | null = null;

/** Register `focus` for `panelId`. Returns an unregister function. */
export function registerPanelFocus(panelId: string, focus: PanelFocusHandler): () => void {
  handlers.set(panelId, focus);
  if (pending?.panelId === panelId) attempt(pending);
  return () => {
    if (handlers.get(panelId) === focus) handlers.delete(panelId);
  };
}

/**
 * Run the panel's registered focus handler. Returns whether it moved focus (false when there is no
 * handler or it focused nothing).
 */
export function focusRegisteredPanel(panelId: string): boolean {
  const before = document.activeElement;
  const focused = handlers.get(panelId)?.() ?? false;
  return focused && document.activeElement !== before;
}

/**
 * Move keyboard focus into a panel: its widget, now or once it can take focus. Meanwhile focus
 * waits in the panel's `content`, so it is already where it was asked to go. Focus already inside
 * the panel stays put. A `visible` request (keyboard navigation) shows the focus it moves as such,
 * and for a panel with no handler lands on the element it marks for autofocus or its first tabbable
 * one; a request from a click or activation focuses the way the click would. Nothing is asked
 * while focus is held for the user (`focus-hold.ts`: a tab an agent's command brought up).
 */
export function requestPanelFocus(
  panelId: string,
  content: HTMLElement | null,
  { visible = false }: { visible?: boolean } = {},
): void {
  if (isPanelFocusHeld()) return;
  installRequestListeners();
  const request: FocusRequest = { panelId, content, visible, madeAt: performance.now() };
  pending = request;
  if (attempt(request)) return;
  // Waiting on the content element itself, which doesn't count as the widget having focus.
  if (content && !holdsFocus(content)) waitIn(content);
  // A tab switched to can be unhidden a frame later (dockview's "always"-rendered panels), and its
  // hidden elements can't take focus until then.
  retryNextFrame(request);
}

/** The panel's widget can take focus now: complete a request waiting for it. */
export function notifyPanelReady(panelId: string): void {
  if (pending?.panelId === panelId) attempt(pending);
}

/**
 * Whether focus is on something of the panel's: inside its content (not just waiting on the content
 * element itself), or inside what it shows elsewhere (a browser page, laid over the layout).
 */
function panelHoldsFocus({ panelId, content }: FocusRequest): boolean {
  const active = document.activeElement;
  if (!active || active === content) return false;
  return (
    holdsFocus(content) || active.closest(`[${PANEL_OWNER_ATTR}="${CSS.escape(panelId)}"]`) !== null
  );
}

/** Whether `node` is the panel's: inside its content or what it shows elsewhere. */
function isPanels({ panelId, content }: FocusRequest, node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  return (
    !!content?.contains(node) ||
    node.closest(`[${PANEL_OWNER_ATTR}="${CSS.escape(panelId)}"]`) !== null
  );
}

/**
 * Try to complete `request`: the panel's handler, or for a visible request to a panel with none,
 * the element it marks for autofocus or its first tabbable one. Returns whether focus is now in
 * the panel's widget.
 */
function attempt(request: FocusRequest): boolean {
  // Held since it was asked: it is dropped, and focus stays where the hold left it.
  if (isPanelFocusHeld()) {
    if (pending === request) pending = null;
    return true;
  }
  if (!panelHoldsFocus(request)) {
    const handler = handlers.get(request.panelId);
    if (handler) handler();
    else if (request.visible && request.content) {
      focusWithin(request.content, {
        preferred: PANEL_AUTOFOCUS_ATTR,
        skip: `[${PANEL_HEADER_ATTR}]`,
      });
    }
  }
  if (!panelHoldsFocus(request)) return false;
  if (pending === request) pending = null;
  return true;
}

function retryNextFrame(request: FocusRequest): void {
  requestAnimationFrame(() => {
    if (pending === request) attempt(request);
  });
}

/**
 * Hold focus on the panel's content element while its widget can't take it. It is no control of
 * its own, so it draws no focus outline.
 */
function waitIn(content: HTMLElement): void {
  if (!content.hasAttribute("tabindex")) {
    content.tabIndex = -1;
    content.style.outline = "none";
  }
  content.focus({ preventScroll: true });
}

let listenersInstalled = false;

/**
 * The user pressing or typing anywhere outside the waiting panel (after it was asked to take focus)
 * drops its request: a slow widget never takes focus back from where they went. Focus moved by
 * code meanwhile (a dialog or menu closing hands focus back to what had it before) only tries the
 * request again once that settles.
 */
function installRequestListeners(): void {
  if (listenersInstalled) return;
  listenersInstalled = true;
  const onInput = (e: Event) => {
    if (!pending || e.timeStamp < pending.madeAt || isPanels(pending, e.target)) return;
    pending = null;
  };
  document.addEventListener("pointerdown", onInput, true);
  document.addEventListener("keydown", onInput, true);
  document.addEventListener(
    "focusin",
    () => {
      if (pending && !panelHoldsFocus(pending)) retryNextFrame(pending);
    },
    true,
  );
}

/** For tests: forget the request waiting for a widget. */
export function resetPanelFocusRequest(): void {
  pending = null;
}
