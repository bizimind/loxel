/**
 * Translates DOM KeyboardEvents into VT escape sequences for the thin GPU terminal shell.
 *
 * Matches Loxel's exact xterm.js keybinding behavior (Terminal.tsx):
 * - Shift+Enter -> `ESC CR` (`\x1b\r`)
 * - Ctrl+Enter -> CSI-u `\x1b[13;5u`
 * - Cmd+K (clear), Cmd+L (`\x0c`), Cmd+Backspace (`\x15`), Cmd+Delete (`\x0b`),
 *   Cmd+ArrowUp/Down (scroll top/bottom), Cmd+ArrowLeft (`\x01`), Cmd+ArrowRight (`\x05`)
 * - Alt+ArrowLeft (`\x1bb`), Alt+ArrowRight (`\x1bf`), `macOptionIsMeta`
 * - App-level shortcuts (Cmd+N, Cmd+W, Cmd+F, Cmd+G, Cmd+C/V, etc.) return `{ action: "passthrough" }`
 *   so the global keybinding system & Electron Edit menu handle them.
 */
import { MODE_APP_CURSOR } from "@/api/terminal-screen-protocol";

export type KeyDecision =
  | { action: "send"; data: string; predictiveChar?: string }
  | { action: "scroll"; target: "top" | "bottom" }
  | { action: "clear" }
  | { action: "copy" }
  | { action: "passthrough" }
  | { action: "ignore" };

function modifierCode(ev: Pick<KeyboardEvent, "shiftKey" | "altKey" | "ctrlKey">): number {
  let code = 1;
  if (ev.shiftKey) code += 1;
  if (ev.altKey) code += 2;
  if (ev.ctrlKey) code += 4;
  return code;
}

const ARROW_FINALS: Readonly<Record<string, string>> = {
  ArrowUp: "A",
  ArrowDown: "B",
  ArrowRight: "C",
  ArrowLeft: "D",
  Home: "H",
  End: "F",
};

const TILDE_CODES: Readonly<Record<string, number>> = {
  Insert: 2,
  Delete: 3,
  PageUp: 5,
  PageDown: 6,
  F5: 15,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 21,
  F11: 23,
  F12: 24,
};

const F1_F4_FINALS: Readonly<Record<string, string>> = { F1: "P", F2: "Q", F3: "R", F4: "S" };

export function translateTerminalKeyEvent(
  ev: Pick<
    KeyboardEvent,
    "key" | "code" | "shiftKey" | "ctrlKey" | "altKey" | "metaKey" | "isComposing"
  >,
  modes: number,
  hasSelection: boolean,
): KeyDecision {
  // Never intercept active IME composition or dead keys — textarea handles them via compositionend
  if (ev.isComposing || ev.key === "Process" || ev.key === "Dead") {
    return { action: "ignore" };
  }

  // Standalone modifiers produce nothing
  if (
    ev.key === "Shift" ||
    ev.key === "Control" ||
    ev.key === "Alt" ||
    ev.key === "Meta" ||
    ev.key === "CapsLock"
  ) {
    return { action: "ignore" };
  }

  // Modified Enter for TUI coding agents (newline without submit)
  if (ev.key === "Enter" && (ev.shiftKey || ev.ctrlKey) && !ev.metaKey && !ev.altKey) {
    return { action: "send", data: ev.shiftKey ? "\x1b\r" : "\x1b[13;5u" };
  }

  // Cmd+key shortcuts (macOS)
  if (ev.metaKey) {
    if (ev.key === "k") return { action: "clear" };
    if (ev.key === "l") return { action: "send", data: "\x0c" };
    if (ev.key === "Backspace") return { action: "send", data: "\x15" };
    if (ev.key === "Delete") return { action: "send", data: "\x0b" };
    if (ev.key === "ArrowUp") return { action: "scroll", target: "top" };
    if (ev.key === "ArrowDown") return { action: "scroll", target: "bottom" };
    if (ev.key === "ArrowLeft") return { action: "send", data: "\x01" };
    if (ev.key === "ArrowRight") return { action: "send", data: "\x05" };
    if (ev.key === "c" && !ev.shiftKey && !ev.altKey && !ev.ctrlKey && hasSelection) {
      return { action: "copy" };
    }
    // Pass Cmd+N, Cmd+W, Cmd+F, Cmd+G, Cmd+V, etc. to global keybindings / browser
    return { action: "passthrough" };
  }

  // Alt+arrow word navigation
  if (ev.altKey && !ev.ctrlKey && !ev.shiftKey) {
    if (ev.key === "ArrowLeft") return { action: "send", data: "\x1bb" };
    if (ev.key === "ArrowRight") return { action: "send", data: "\x1bf" };
    if (ev.key === "Backspace") return { action: "send", data: "\x1b\x7f" };
  }

  // Pass global Ctrl+Shift navigation shortcuts through to Loxel keybindings
  if (ev.ctrlKey && ev.shiftKey && ARROW_FINALS[ev.key]) {
    return { action: "passthrough" };
  }

  // Basic control keys
  if (ev.key === "Enter") return { action: "send", data: "\r" };
  if (ev.key === "Backspace") return { action: "send", data: ev.ctrlKey ? "\x08" : "\x7f" };
  if (ev.key === "Tab") return { action: "send", data: ev.shiftKey ? "\x1b[Z" : "\t" };
  if (ev.key === "Escape") return { action: "send", data: "\x1b" };

  // Arrows / Home / End
  const arrow = ARROW_FINALS[ev.key];
  if (arrow) {
    const mod = modifierCode(ev);
    if (mod > 1) return { action: "send", data: `\x1b[1;${mod}${arrow}` };
    const appCursor = (modes & MODE_APP_CURSOR) !== 0;
    return { action: "send", data: appCursor ? `\x1bO${arrow}` : `\x1b[${arrow}` };
  }

  // F1..F4
  const f14 = F1_F4_FINALS[ev.key];
  if (f14) {
    const mod = modifierCode(ev);
    return { action: "send", data: mod > 1 ? `\x1b[1;${mod}${f14}` : `\x1bO${f14}` };
  }

  // Insert / Delete / PageUp / PageDown / F5..F12
  const tilde = TILDE_CODES[ev.key];
  if (tilde !== undefined) {
    const mod = modifierCode(ev);
    return { action: "send", data: mod > 1 ? `\x1b[${tilde};${mod}~` : `\x1b[${tilde}~` };
  }

  // Ctrl+key combinations
  if (ev.ctrlKey && ev.key.length === 1) {
    const lower = ev.key.toLowerCase();
    const cc = lower.charCodeAt(0);
    if (cc >= 97 && cc <= 122) {
      const ctrlByte = String.fromCharCode(cc - 96);
      return { action: "send", data: ev.altKey ? `\x1b${ctrlByte}` : ctrlByte };
    }
    if (ev.key === "@" || ev.key === " ") return { action: "send", data: "\x00" };
    if (ev.key === "[") return { action: "send", data: "\x1b" };
    if (ev.key === "\\") return { action: "send", data: "\x1c" };
    if (ev.key === "]") return { action: "send", data: "\x1d" };
    if (ev.key === "^" || ev.key === "6") return { action: "send", data: "\x1e" };
    if (ev.key === "_" || ev.key === "-") return { action: "send", data: "\x1f" };
  }

  // macOptionIsMeta: Alt + printable key prefixes ESC. On macOS, Option+letter produces accented
  // symbols in `ev.key` (e.g. Option+B -> "∫"), so map physical KeyA..KeyZ / Digit0..Digit9 first.
  if (ev.altKey && !ev.ctrlKey && ev.key.length === 1) {
    let ch = ev.key;
    if (/^Key[A-Z]$/.test(ev.code)) {
      const base = ev.code.slice(3);
      ch = ev.shiftKey ? base : base.toLowerCase();
    } else if (/^Digit[0-9]$/.test(ev.code) && !ev.shiftKey) {
      ch = ev.code.slice(5);
    }
    return { action: "send", data: `\x1b${ch}` };
  }

  // Ordinary printable single character (supports predictive local echo!)
  if (!ev.ctrlKey && !ev.altKey && ev.key.length === 1) {
    return { action: "send", data: ev.key, predictiveChar: ev.key };
  }

  return { action: "ignore" };
}
