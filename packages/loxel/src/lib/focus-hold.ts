/**
 * Showing a panel without giving it the keyboard, when it isn't the user who chose it: a link in a
 * browser page can bring an agent's terminal to the front while the user types.
 *
 * A panel takes focus whenever it is the active one, on mount included, which is some time after
 * the layout with it was asked for. While focus is held no panel does, and what the user types goes
 * nowhere, until they act on the window (click in it or into a page, press a control or a shortcut)
 * or something is opened with focus.
 */
import { onWebviewFocus } from "./webview-focus";

const RELEASING = ["pointerdown", "click"] as const;

let stopWaiting: (() => void) | null = null;

/** Whether panels must leave focus alone. */
export function isPanelFocusHeld(): boolean {
  return stopWaiting !== null;
}

/** Take focus from wherever it is, and keep panels from taking it until the user acts. */
export function holdPanelFocus(): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  hold();
  // Left by a hold on an element: typing ends that one, but must never end this one.
  window.removeEventListener("keydown", releasePanelFocus, { capture: true });
}

function hold(): void {
  if (stopWaiting) return;
  // A control pressed with the keyboard sends only a click.
  for (const type of RELEASING) window.addEventListener(type, releasePanelFocus, { capture: true });
  const offWebviewFocus = onWebviewFocus(releasePanelFocus);
  stopWaiting = () => {
    for (const type of RELEASING) {
      window.removeEventListener(type, releasePanelFocus, { capture: true });
    }
    offWebviewFocus();
    window.removeEventListener("keydown", releasePanelFocus, { capture: true });
  };
}

/**
 * Keep panels from taking focus from `element`, which gets it back if it lost it, until the user
 * acts, by typing there too.
 */
export function holdFocusOn(element: HTMLElement): void {
  hold();
  if (document.activeElement !== element) element.focus({ preventScroll: true });
  window.addEventListener("keydown", releasePanelFocus, { capture: true, once: true });
}

/** The user acted: panels take focus again as they are activated. */
export function releasePanelFocus(): void {
  stopWaiting?.();
  stopWaiting = null;
}
