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
import { PANEL_AUTOFOCUS_ATTR, PANEL_HEADER_ATTR, panelHost } from "./focus-targets";

/**
 * Focuses the panel's widget; returns false when it had nothing to focus (e.g. still loading), and
 * "soon" when it calls `notifyPanelReady` within a frame to be asked again. Moving focus makes the
 * browser lay out the page at once, which is slow in the middle of a change of the layout: a panel
 * that answers "soon" has it done once, with the frame.
 */
type PanelFocusHandler = () => boolean | "soon";

const handlers = new Map<string, PanelFocusHandler>();

interface FocusRequest {
  panelId: string;
  /** The panel's content element in dockview, where focus waits when the panel has no host. */
  content: HTMLElement | null;
  /** From keyboard navigation: focus shows as such (see `focusVisibly`). */
  visible: boolean;
  /** When it was made, so the input that made it doesn't count as input elsewhere. */
  madeAt: number;
  /** The user pressed or typed in the waiting panel since: focus moving after that is theirs. */
  touched: boolean;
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
  return focused === "soon" || (focused && document.activeElement !== before);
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
  const request: FocusRequest = {
    panelId,
    content,
    visible,
    madeAt: performance.now(),
    touched: false,
  };
  pending = request;
  if (attempt(request)) return;
  waitInContent(request);
  // A tab switched to can be unhidden a frame later (dockview's "always"-rendered panels), and its
  // hidden elements can't take focus until then.
  retryNextFrame(request);
}

/** The panel's widget can take focus now: complete a request waiting for it. */
export function notifyPanelReady(panelId: string): void {
  if (pending?.panelId === panelId) attempt(pending);
}

/**
 * Where the panel's content is: its host, or its content element in dockview. Looked up each time,
 * as a new panel's host mounts after it is asked to take focus.
 */
function contentOf({ panelId, content }: FocusRequest): HTMLElement | null {
  return panelHost(panelId) ?? content;
}

/**
 * Whether focus is on something of the panel's: inside its content (not just waiting on the content
 * element or the host itself), or inside what it shows elsewhere (its host, laid over the layout).
 */
function panelHoldsFocus(request: FocusRequest): boolean {
  const active = document.activeElement;
  const host = panelHost(request.panelId);
  if (!active || active === request.content || active === host) return false;
  return holdsFocus(request.content) || holdsFocus(host);
}

/** Whether `node` is the panel's: inside its content or what it shows elsewhere. */
function isPanels({ panelId, content }: FocusRequest, node: EventTarget | null): boolean {
  if (!(node instanceof Element)) return false;
  return !!content?.contains(node) || !!panelHost(panelId)?.contains(node);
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
    const content = contentOf(request);
    if (handler) {
      // It stays the pending request, for the panel's `notifyPanelReady`.
      if (handler() === "soon") return true;
    } else if (request.visible && content) {
      focusWithin(content, { preferred: PANEL_AUTOFOCUS_ATTR, skip: `[${PANEL_HEADER_ATTR}]` });
    }
  }
  if (!panelHoldsFocus(request)) return false;
  if (pending === request) pending = null;
  return true;
}

function retryNextFrame(request: FocusRequest): void {
  requestAnimationFrame(() => {
    if (pending !== request || attempt(request) || request.touched) return;
    // Code moved focus off the waiting panel: a dialog closing hands it back to what had it before.
    // It waits in the panel again, or the next key would count as the user going elsewhere. One
    // still open keeps its focus until then.
    if (document.activeElement?.closest(OVERLAY)) retryNextFrame(request);
    else waitInContent(request);
  });
}

/** What takes focus over the panels while it is open. */
const OVERLAY = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]';

/** Wait on the content element itself, which doesn't count as the widget having focus. */
function waitInContent(request: FocusRequest): void {
  const content = contentOf(request);
  if (content && !holdsFocus(content)) waitIn(content);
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
 * request again, or waits again, once that settles.
 */
function installRequestListeners(): void {
  if (listenersInstalled) return;
  listenersInstalled = true;
  const onInput = (e: Event) => {
    if (!pending || e.timeStamp < pending.madeAt) return;
    if (isPanels(pending, e.target)) pending.touched = true;
    else pending = null;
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

/** Drop a waiting request once focus was moved off its panel for the user (keyboard navigation). */
export function dropRequestIfLeft(): void {
  if (pending && !holdsFocus(contentOf(pending))) pending = null;
}

/** For tests: forget the request waiting for a widget. */
export function resetPanelFocusRequest(): void {
  pending = null;
}
