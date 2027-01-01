/**
 * One moment of a terminal's screen: what the terminal host streams and the renderer draws. Lines
 * are numbered from the first one the terminal printed: the screen starts at `top`, and the history
 * above it goes back to `historyStart`. A resize or a clear renumbers them, which `generation` says.
 */
import type { ScreenRow } from "./screen-row";
import { rowChecksum } from "./screen-row";

export type CursorStyle = "block" | "underline" | "bar";
/** What the program wants to hear of the mouse. */
export type MouseTracking = "none" | "x10" | "vt200" | "drag" | "any";
export type MouseEncoding = "default" | "sgr" | "sgr-pixels";

export interface ScreenModes {
  /** Whether a full-screen program's own screen is shown, which has no history. */
  isAlternate: boolean;
  applicationCursorKeys: boolean;
  applicationKeypad: boolean;
  bracketedPaste: boolean;
  origin: boolean;
  reverseWraparound: boolean;
  /** Whether the program wants to hear of the terminal gaining and losing focus. */
  reportsFocus: boolean;
  wraparound: boolean;
  insert: boolean;
  isCursorHidden: boolean;
  /** Null when the program has not chosen one. */
  cursorStyle: CursorStyle | null;
  cursorBlink: boolean | null;
  mouseTracking: MouseTracking;
  mouseEncoding: MouseEncoding;
}

export const DEFAULT_MODES: ScreenModes = {
  isAlternate: false,
  applicationCursorKeys: false,
  applicationKeypad: false,
  bracketedPaste: false,
  origin: false,
  reverseWraparound: false,
  reportsFocus: false,
  wraparound: true,
  insert: false,
  isCursorHidden: false,
  cursorStyle: null,
  cursorBlink: null,
  mouseTracking: "none",
  mouseEncoding: "default",
};

/**
 * Whether the program lays out the whole screen and will draw it again at another size: a
 * full-screen one has a screen of its own, and one that draws on the normal screen hides the cursor
 * (agent TUIs do). Wrapping such a screen's lines anew would only break its boxes.
 */
export const isDrawnByProgram = ({ isAlternate, isCursorHidden }: ScreenModes): boolean =>
  isAlternate || isCursorHidden;

/** Where a program changed a color, by its number: 0 to 255 in the palette, then these. */
export const SPECIAL_COLORS = { foreground: 256, background: 257, cursor: 258 } as const;

export interface ScreenState {
  /** Counts up with every captured change of the session's screen. */
  version: number;
  cols: number;
  /** As many as the screen is high. */
  rows: readonly ScreenRow[];
  /** At `cols`, or past it, when the next character wraps. */
  cursorX: number;
  cursorY: number;
  modes: ScreenModes;
  title: string;
  /** Lines before this one are gone. */
  historyStart: number;
  /** The number of the screen's first line. */
  top: number;
  generation: number;
  /** The colors the program changed, as 0xRRGGBB. */
  colors: ReadonlyMap<number, number>;
}

const FLAGS = [
  "isAlternate",
  "applicationCursorKeys",
  "applicationKeypad",
  "bracketedPaste",
  "origin",
  "reverseWraparound",
  "reportsFocus",
  "wraparound",
  "insert",
  "isCursorHidden",
] as const satisfies (keyof ScreenModes)[];
const CURSOR_STYLES = [null, "block", "underline", "bar"] as const;
const CURSOR_BLINKS = [null, false, true] as const;
const TRACKINGS = ["none", "x10", "vt200", "drag", "any"] as const;
const ENCODINGS = ["default", "sgr", "sgr-pixels"] as const;

/** The modes as one number: a bit for each flag, then two or three for each choice. */
export function packModes(modes: ScreenModes): number {
  let packed = 0;
  for (const [bit, flag] of FLAGS.entries()) if (modes[flag]) packed |= 1 << bit;
  packed |= CURSOR_STYLES.indexOf(modes.cursorStyle) << 10;
  packed |= CURSOR_BLINKS.indexOf(modes.cursorBlink) << 12;
  packed |= TRACKINGS.indexOf(modes.mouseTracking) << 14;
  packed |= ENCODINGS.indexOf(modes.mouseEncoding) << 17;
  return packed;
}

export function unpackModes(packed: number): ScreenModes {
  const flag = (bit: number) => (packed & (1 << bit)) !== 0;
  return {
    isAlternate: flag(0),
    applicationCursorKeys: flag(1),
    applicationKeypad: flag(2),
    bracketedPaste: flag(3),
    origin: flag(4),
    reverseWraparound: flag(5),
    reportsFocus: flag(6),
    wraparound: flag(7),
    insert: flag(8),
    isCursorHidden: flag(9),
    cursorStyle: CURSOR_STYLES[(packed >> 10) & 3] ?? null,
    cursorBlink: CURSOR_BLINKS[(packed >> 12) & 3] ?? null,
    mouseTracking: TRACKINGS[(packed >> 14) & 7] ?? "none",
    mouseEncoding: ENCODINGS[(packed >> 17) & 3] ?? "default",
  };
}

/** A checksum of what a screen shows, to find a renderer that has drifted from its host. */
export function screenChecksum(state: ScreenState, checksumOf = rowChecksum): number {
  let hash = Math.imul(state.cols, 31) + state.rows.length;
  for (const row of state.rows) hash = Math.imul(hash ^ checksumOf(row), 0x01000193);
  hash = Math.imul(hash ^ state.cursorX, 0x01000193);
  hash = Math.imul(hash ^ state.cursorY, 0x01000193);
  return Math.imul(hash ^ packModes(state.modes), 0x01000193) >>> 0;
}
