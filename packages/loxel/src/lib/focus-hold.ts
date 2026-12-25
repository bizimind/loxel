/**
 * Showing a panel without giving it the keyboard, when the user may be typing elsewhere: a command an
 * agent runs (`loxel tabs close`) or a link in another app can bring a terminal to the front.
 *
 * A panel takes focus whenever it is the active one, on mount included, which is some time after
 * the layout with it was asked for. While focus is held no panel does, and what the user types goes
 * nowhere, until they act on the window (click in it or into a page, press a control or a shortcut)
 * or something is opened with focus. That covers what would hand them a terminal without either:
 * Tab, which moves on from where focus was, and a dialog, which returns it on closing.
 */
import { onWebviewFocus } from "./webview-focus";

const RELEASING = ["pointerdown", "click"] as const;

let stopWaiting: (() => void) | null = null;

/** The inputs typed text does nothing in: a dialog's controls, which stay usable with the keyboard. */
const NOT_TEXT = [
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]
  .map((type) => `[type="${type}"]`)
  .join(", ");
/** What takes typed text: a terminal's or an editor's input, or a field. */
const TEXT_TARGET = `input:not(${NOT_TEXT}), textarea, [contenteditable="true"], [role="textbox"]`;

function ignoreTab(event: KeyboardEvent): void {
  if (event.key !== "Tab" || event.metaKey || event.ctrlKey || event.altKey) return;
  // With a control focused, as in a dialog asking something, Tab moves among them as usual.
  if (document.activeElement === null || document.activeElement === document.body) {
    event.preventDefault();
  }
}

function refuseTextFocus({ target }: FocusEvent): void {
  if (target instanceof HTMLElement && target.matches(TEXT_TARGET)) target.blur();
}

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
  window.addEventListener("keydown", ignoreTab, { capture: true });
  window.addEventListener("focusin", refuseTextFocus, { capture: true });
}

function stopGuarding(): void {
  window.removeEventListener("keydown", ignoreTab, { capture: true });
  window.removeEventListener("focusin", refuseTextFocus, { capture: true });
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
    stopGuarding();
    window.removeEventListener("keydown", releasePanelFocus, { capture: true });
  };
}

/**
 * Keep panels from taking focus from `element`, which gets it back if it lost it, until the user
 * acts, by typing there too.
 */
export function holdFocusOn(element: HTMLElement): void {
  hold();
  stopGuarding();
  if (document.activeElement !== element) element.focus({ preventScroll: true });
  window.addEventListener("keydown", releasePanelFocus, { capture: true, once: true });
}

/** The user acted: panels take focus again as they are activated. */
export function releasePanelFocus(): void {
  stopWaiting?.();
  stopWaiting = null;
}
