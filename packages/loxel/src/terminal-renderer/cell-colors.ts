/** The colors a cell is drawn in: its own, inverted, dimmed, selected, matched or under the cursor. */
import { paletteColor } from "@/terminal-screen/palette";
import { SPECIAL_COLORS } from "@/terminal-screen/screen-model";
import { BG, COLOR_MASK, COLOR_MODE, COLOR_MODE_MASK, FG } from "@/terminal-screen/screen-row";

import type { TerminalTheme } from "./terminal-look";
import { withContrast } from "./xterm/contrast";

/** The background of a search match, and the color its outline is drawn in. */
export const MATCH_BACKGROUND = 0xfacc15;

/** What marks a cell beyond its own attributes. */
export type CellMark = "none" | "selected" | "match" | "cursor";

export interface CellColors {
  /** 0xRRGGBB. */
  foreground: number;
  /** 0xRRGGBB, or -1 for the terminal's own background. */
  background: number;
  /** Whether the text is drawn at half its strength. */
  isDim: boolean;
}

/** Dim text is held to more than the full contrast: it is small, secondary text. */
const DIM_CONTRAST = 1.4;
const mixHalf = (under: number, over: number): number => {
  let mixed = 0;
  for (const bits of [16, 8, 0]) {
    const from = (under >> bits) & 0xff;
    // The strength of half a byte's range, as xterm.js blends a selection.
    mixed |= (from + Math.round((((over >> bits) & 0xff) - from) * (0x80 / 0xff))) << bits;
  }
  return mixed;
};
const average = (a: number, b: number): number =>
  (((((a >> 16) & 0xff) + ((b >> 16) & 0xff)) >> 1) << 16) |
  (((((a >> 8) & 0xff) + ((b >> 8) & 0xff)) >> 1) << 8) |
  (((a & 0xff) + (b & 0xff)) >> 1);

/**
 * Whether a character is a shape that continues its neighbours' (box drawing, blocks, Powerline):
 * its color is as much background as text, so contrast leaves it alone.
 */
export const isShape = (code: number): boolean =>
  (code >= 0x2500 && code <= 0x259f) || (code >= 0xe0a4 && code <= 0xe0d6);

export class ColorResolver {
  private readonly palette = new Uint32Array(256);
  private foreground = 0;
  background = 0;
  private cursor = 0;
  private readonly contrasts = new Map<number, number>();

  constructor(
    private readonly theme: TerminalTheme,
    /** Colors the program changed, by number. */
    overrides: ReadonlyMap<number, number>,
  ) {
    for (let index = 0; index < 256; index++) {
      this.palette[index] = overrides.get(index) ?? paletteColor(index, theme.ansi);
    }
    this.foreground = overrides.get(SPECIAL_COLORS.foreground) ?? theme.foreground;
    this.background = overrides.get(SPECIAL_COLORS.background) ?? theme.background;
    this.cursor = overrides.get(SPECIAL_COLORS.cursor) ?? theme.cursor;
  }

  get cursorColor(): number {
    return this.cursor;
  }

  /** The color of a word's color part; `fallback` for the default color. */
  colorOf(word: number, fallback: number): number {
    switch (word & COLOR_MODE_MASK) {
      case COLOR_MODE.default:
        return fallback;
      case COLOR_MODE.rgb:
        return word & COLOR_MASK;
      default:
        return this.palette[word & 0xff]!;
    }
  }

  /** The colors of a cell with these color words, showing the character `code`. */
  resolve(foreground: number, background: number, code: number, mark: CellMark): CellColors {
    if (mark === "cursor") {
      const text = this.adjust(this.cursor, this.theme.background, false, code);
      return { foreground: text, background: this.cursor, isDim: false };
    }
    const isInverse = (foreground & FG.inverse) !== 0;
    const [front, behind] = isInverse ? [background, foreground] : [foreground, background];
    const hasBackground = isInverse || (background & COLOR_MODE_MASK) !== 0;
    let back = this.colorOf(behind, isInverse ? this.foreground : this.background);
    let text = this.textColor(front, isInverse, (foreground & FG.bold) !== 0);
    let isDim = (background & BG.dim) !== 0;
    if (mark === "selected") {
      const { selection } = this.theme;
      if (isShape(code)) {
        const isPlainInverse = isInverse && (background & COLOR_MODE_MASK) === 0;
        text = isPlainInverse ? selection : mixHalf(text, selection);
      }
      back = hasBackground ? mixHalf(back, selection) : selection;
      isDim = false;
    } else if (mark === "match") back = MATCH_BACKGROUND;
    const adjusted = this.adjust(back, text, isDim, code);
    return {
      foreground: adjusted,
      background: hasBackground || mark !== "none" ? back : -1,
      // A dim color that had to change is drawn as it is.
      isDim: isDim && adjusted === text,
    };
  }

  private textColor(word: number, isInverse: boolean, isBold: boolean): number {
    const mode = word & COLOR_MODE_MASK;
    if (mode === COLOR_MODE.palette16 || mode === COLOR_MODE.palette256) {
      const index = word & 0xff;
      // Bold text in one of the first eight colors is drawn in its bright one.
      return this.palette[isBold && index < 8 ? index + 8 : index]!;
    }
    return this.colorOf(word, isInverse ? this.background : this.foreground);
  }

  private adjust(back: number, text: number, isDim: boolean, code: number): number {
    const { minimumContrast } = this.theme;
    if (minimumContrast === 1 || isShape(code)) return text;
    const key = (isDim ? 2 ** 48 : 0) + back * 2 ** 24 + text;
    let adjusted = this.contrasts.get(key);
    if (adjusted === undefined) {
      if (isDim) {
        // Measured as it is drawn, half over the background.
        const drawn = average(back, text);
        const readable = withContrast(back, drawn, minimumContrast * DIM_CONTRAST);
        adjusted = readable === drawn ? text : readable;
      } else adjusted = withContrast(back, text, minimumContrast);
      if (this.contrasts.size > 20_000) this.contrasts.clear();
      this.contrasts.set(key, adjusted);
    }
    return adjusted;
  }
}
