/**
 * Keep app keybindings working while a browser panel's `<webview>` has keyboard focus.
 *
 * Keys typed in a webview go to its guest process and never reach the window's document, where
 * the keybinding listener lives. Each window's renderer reports the keystrokes that start one of
 * its bindings — or that every keystroke should be captured while a chord is in progress. Those
 * keystrokes typed in a webview it hosts are withheld from the page and forwarded to the
 * renderer, which resolves them like a document keydown.
 *
 * The window itself gives up the few bound keystrokes the renderer lists as `window`: in a focused
 * text field macOS's text system beeps at them before the page can handle them
 * (mac-writing-direction.ts), and keys taken before the page never beep.
 */
import type { WebContents } from "electron";

import { inputToKeyCombo, isModifierKey } from "../store/keybindings/key-combo";
import { onAppWindowMessage } from "./app-windows";
import { isDispatchingControlInput } from "./control-input";
import { SET_KEYSTROKE_INTERCEPTION, WEBVIEW_FOCUSED, WEBVIEW_KEYSTROKE } from "./ipc-channels";

interface Interception {
  combos: ReadonlySet<string>;
  captureAll: boolean;
  /** Keystrokes taken from the window itself rather than from its webviews. */
  window: ReadonlySet<string>;
}

/** Keystroke interception per host renderer (webContents id). */
const interceptionByHost = new Map<number, Interception>();

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseInterception(value: unknown): Interception | null {
  if (typeof value !== "object" || value === null) return null;
  const { combos, captureAll, window } = value as Record<string, unknown>;
  if (!isStringArray(combos) || !isStringArray(window)) return null;
  if (typeof captureAll !== "boolean") return null;
  return { combos: new Set(combos), captureAll, window: new Set(window) };
}

export function installWebviewKeystrokeForwarding(): void {
  onAppWindowMessage(SET_KEYSTROKE_INTERCEPTION, (event, value: unknown) => {
    const interception = parseInterception(value);
    if (!interception) return;
    const host = event.sender;
    if (!interceptionByHost.has(host.id)) {
      host.once("destroyed", () => interceptionByHost.delete(host.id));
    }
    interceptionByHost.set(host.id, interception);
  });
}

/** Attach to every webContents (from `web-contents-created`): webviews, and the app's windows. */
export function forwardWebviewKeystrokes(contents: WebContents): void {
  if (contents.getType() === "window") {
    forwardWindowKeystrokes(contents);
    return;
  }
  if (contents.getType() !== "webview") return;
  // Focus entering a webview fires no focusin in the host document; tell the host so it can
  // recompute the keystrokes to intercept for the new focus (e.g. ⌘F for find in page).
  contents.on("focus", () => {
    const host = contents.hostWebContents;
    if (host && !host.isDestroyed()) host.send(WEBVIEW_FOCUSED);
  });
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isComposing || isModifierKey(input.key)) return;
    // A browser control client's keys are the page's, never Loxel's shortcuts.
    if (isDispatchingControlInput(contents)) return;
    const host = contents.hostWebContents;
    if (!host || host.isDestroyed()) return;
    const interception = interceptionByHost.get(host.id);
    if (!interception) return;
    const combo = inputToKeyCombo(input);
    if (!interception.captureAll && !interception.combos.has(combo)) return;
    event.preventDefault();
    host.send(WEBVIEW_KEYSTROKE, combo, input.isAutoRepeat);
  });
}

/** Take the keystrokes a window's renderer listed as `window` before its page gets them. */
function forwardWindowKeystrokes(contents: WebContents): void {
  contents.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isComposing || isModifierKey(input.key)) return;
    const combo = inputToKeyCombo(input);
    if (!interceptionByHost.get(contents.id)?.window.has(combo)) return;
    event.preventDefault();
    contents.send(WEBVIEW_KEYSTROKE, combo, input.isAutoRepeat);
  });
}
