/** The keys Loxel gives a meaning of its own in terminals, before a terminal's usual ones. */

export type TerminalShortcut =
  /** Send this instead of what the key usually sends. */
  | { type: "send"; data: string }
  | { type: "clear" | "scroll-to-top" | "scroll-to-bottom" }
  /** Nothing, and nothing of the terminal's either. */
  | { type: "ignore" };

/** What `event` means here; null leaves it to the terminal, and to the app's own shortcuts. */
export function terminalShortcut(event: KeyboardEvent): TerminalShortcut | null {
  // Block modified Enter on ALL event types (keydown, keypress, keyup) to prevent
  // the keypress from generating a second newline via the normal input path.
  // Only send the actual escape sequence on keydown.
  if (
    event.key === "Enter" &&
    (event.shiftKey || event.ctrlKey) &&
    !event.metaKey &&
    !event.altKey
  ) {
    if (event.type !== "keydown") return { type: "ignore" };
    return { type: "send", data: event.shiftKey ? "\x1b\r" : "\x1b[13;5u" };
  }

  if (event.type !== "keydown") return null;

  // --- Cmd+key ---
  // Cmd+N, Cmd+W and find (Cmd+F, Cmd+G) are handled by the global keybinding system
  // (useKeybindings), which picks them up from the DOM.
  if (event.metaKey) {
    switch (event.key) {
      case "k":
        return { type: "clear" };
      case "l":
        return { type: "send", data: "\x0c" };
      case "Backspace":
        return { type: "send", data: "\x15" };
      case "Delete":
        return { type: "send", data: "\x0b" };
      case "ArrowUp":
        return { type: "scroll-to-top" };
      case "ArrowDown":
        return { type: "scroll-to-bottom" };
      case "ArrowLeft":
        return { type: "send", data: "\x01" };
      case "ArrowRight":
        return { type: "send", data: "\x05" };
      default:
        break;
    }
  }

  // --- Alt+arrow: word navigation (broader compat than CSI modified arrows) ---
  if (event.altKey && event.key === "ArrowLeft") return { type: "send", data: "\x1bb" };
  if (event.altKey && event.key === "ArrowRight") return { type: "send", data: "\x1bf" };
  return null;
}
