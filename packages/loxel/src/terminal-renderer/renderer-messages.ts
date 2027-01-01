/**
 * What a window's main thread and its terminal renderer, a worker, tell each other. Screens never
 * pass here: the worker gets them from the server itself. `view` numbers a mounted terminal panel.
 */
import type { ScreenModes } from "@/terminal-screen/screen-model";

import type { TerminalLook } from "./terminal-look";

/** A font face the worker has to load, since it shares none with the page. */
export interface FontFaceSource {
  family: string;
  source: string;
  weight: string;
  unicodeRange?: string;
}

/** A cell of what a view shows: a column, and a row from its top. Boundaries round to a cell's edge. */
export interface PointerPlace {
  /** CSS pixels from the canvas's top left corner. */
  x: number;
  y: number;
}

export interface CanvasSize {
  width: number;
  height: number;
}

export type ToRenderer =
  | { type: "look"; look: TerminalLook; fonts: FontFaceSource[] }
  | {
      type: "mount";
      view: number;
      terminalId: string;
      /** The address of the terminal's server for screens. */
      socketUrl: string;
    }
  | { type: "unmount"; view: number }
  /** A canvas for some view to be shown on, by the number `show` names it with. */
  | { type: "canvas"; id: number; canvas: OffscreenCanvas }
  | { type: "drop-canvas"; id: number }
  /** Draw the background on a canvas at a size, so that what is drawn later shows at once. */
  | { type: "prepare-canvas"; id: number; size: CanvasSize }
  /**
   * The panel is on screen: it gets frames from now on, drawn on canvas `canvas`, which has this
   * size in device pixels. One that is on screen already is drawn on the one it had too, where that
   * is for the same display, until `settled`.
   */
  | { type: "show"; view: number; canvas: number; size: CanvasSize }
  /** The page shows the view's newest canvas, and these of the ones before it no more. */
  | { type: "settled"; view: number; canvases: number[] }
  | { type: "hide"; view: number }
  /**
   * The user may show a hidden panel next: have its screen here for a while, and drawn on `canvas`,
   * as `show` does.
   */
  | { type: "warm"; view: number; canvas: number; size: CanvasSize }
  /**
   * The cells that fit in the panel now; null while another window decides the terminal's size,
   * which it then has here too. Comes with every change, before the program hears of it.
   */
  | { type: "size"; view: number; size: { cols: number; rows: number } | null }
  /** Whether it has the keyboard, and the window the system's focus. */
  | { type: "focus"; view: number; isFocused: boolean }
  /** By lines, up when negative, or all the way. */
  | { type: "scroll"; view: number; to: number | "top" | "bottom" }
  /** By CSS pixels, up when negative. The parts of lines add up. */
  | { type: "scroll-pixels"; view: number; by: number }
  | {
      type: "select";
      view: number;
      action: "start" | "extend" | "end";
      at: PointerPlace;
      /** 1 selects characters, 2 words, 3 lines. */
      clicks: number;
      isBlock: boolean;
    }
  /** The menu was asked for at a place: select its word, unless it is in the selection. */
  | { type: "select-word"; view: number; at: PointerPlace }
  | { type: "select-all"; view: number }
  /** Option or Alt was held for a click: bring the program's cursor there. Answered with `keys`. */
  | { type: "move-cursor"; view: number; at: PointerPlace }
  | { type: "clear-selection"; view: number }
  /** The pointer moved over the terminal, or left it. */
  | { type: "hover"; view: number; at: PointerPlace | null }
  /** Underline a link in the line a `hovered` message quoted, or none. */
  | { type: "show-link"; view: number; hover: number; range: readonly [number, number] | null }
  /** The user typed: the cursor shows, the view follows it, and the selection goes. */
  | { type: "typed"; view: number }
  | { type: "search"; view: number; text: string; direction: "next" | "previous"; isNew: boolean }
  | { type: "end-search"; view: number }
  /** Drop the history and all of the screen but the cursor's line. */
  | { type: "clear"; view: number }
  | { type: "retry-connections" }
  /** Whether any of the window can be seen: when not, its terminals need no frames. */
  | { type: "window"; isVisible: boolean }
  /** Answered with a `pong`, which says the worker still runs. */
  | { type: "ping" };

/** What a panel's shell needs to know of its terminal to take input for it. */
export interface ViewState {
  cols: number;
  rows: number;
  modes: ScreenModes;
  /** Where the cursor is on screen, or null when it is scrolled out. */
  cursor: { column: number; row: number } | null;
  /** Whether the view shows the newest output. */
  isAtBottom: boolean;
}

export type FromRenderer =
  | { type: "state"; view: number; state: ViewState }
  /** The selection's text once it is settled; null when there is none. */
  | { type: "selection"; view: number; text: string | null }
  /**
   * The line under the pointer, with the rows it wraps onto; `index` is the character pointed at.
   * `link` is the hyperlink of the program's own there, if any.
   */
  | {
      type: "hovered";
      view: number;
      hover: number;
      text: string;
      index: number;
      link: string | null;
    }
  /** Keys to send to the program for the user. */
  | { type: "keys"; view: number; data: string }
  /** The view was drawn on the canvas that `show` named, and can be seen on it. */
  | { type: "drawn"; view: number; canvas: number }
  /** The view was hidden for a while and let go of its canvas, which is blank and free again. */
  | { type: "released"; view: number }
  | { type: "matches"; view: number; active: number; total: number }
  /** The lines of the focused terminal's screen that changed, by row, for screen readers. */
  | { type: "text"; view: number; rows: number; changed: [number, string][] }
  | { type: "pong" }
  | { type: "log"; level: "info" | "warn" | "error"; message: string }
  /** The canvases belong to a kind of GPU access that is gone: start over with new ones. */
  | { type: "restart"; reason: string }
  /** The renderer cannot draw here at all: panels need another. */
  | { type: "unavailable"; reason: string };
