/**
 * macOS text shortcuts that beep when an app binds them.
 *
 * In a focused text field (an editor, the terminal, a markdown note) macOS's standard key bindings
 * turn ⌃⌘←/→/↓ and ⌃⌥⌘←/→/↓ into writing direction commands, and nothing in the window performs
 * them, so each press plays the error sound even when the page handles the key. The main process
 * takes these from the window before it does (webview-keystrokes.ts), as it does every bound key
 * in a browser page, which never beeps.
 */

import { normalizeKeyCombo } from "./key-combo";

const WRITING_DIRECTION_KEYSTROKES: ReadonlySet<string> = new Set<string>(
  ["ArrowLeft", "ArrowRight", "ArrowDown"]
    .flatMap((key) => [`Ctrl+Cmd+${key}`, `Ctrl+Alt+Cmd+${key}`])
    .map(normalizeKeyCombo),
);

/**
 * Whether `combo` is a writing direction shortcut on this platform (macOS when `macOSVersion`, as
 * `process.getSystemVersion()` reports it, is set).
 */
export function isMacWritingDirectionKeystroke(
  combo: string,
  macOSVersion: string | undefined,
): boolean {
  return macOSVersion !== undefined && WRITING_DIRECTION_KEYSTROKES.has(combo);
}
