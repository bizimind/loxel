/** How a window shows its terminals: the font, the cell it makes, and the colors. */
import type { TerminalColors } from "@/terminal-screen/palette";

export interface TerminalFont {
  /** A CSS `font-family` value. */
  family: string;
  /** In CSS pixels. */
  size: number;
  weight: string;
  weightBold: string;
}

export interface TerminalTheme extends TerminalColors {
  /** Opaque: the theme's selection color over its background. */
  selection: number;
  /** Text is brought to at least this contrast with what is behind it; 1 leaves colors alone. */
  minimumContrast: number;
}

export interface TerminalLook {
  font: TerminalFont;
  theme: TerminalTheme;
  devicePixelRatio: number;
  /** Draw right-to-left text in display order. */
  bidiText: boolean;
}

/** Sizes in device pixels, whole ones. */
export interface CellMetrics {
  cellWidth: number;
  cellHeight: number;
  /** The font's own height, without the line height. */
  charHeight: number;
  /** From the cell's top to the font's. */
  charTop: number;
}

const LINE_HEIGHT = 1.1;

export const fontString = (font: TerminalFont, sizePx: number, style = "", weight = ""): string =>
  `${style} ${weight} ${sizePx}px ${font.family}`.trim();

/**
 * The cell a font makes. The width is rounded to the nearest pixel, within half of one of the font's
 * advance, so that glyphs are drawn sharp and block characters meet.
 */
export function measureCell(
  ctx: OffscreenCanvasRenderingContext2D,
  font: TerminalFont,
  devicePixelRatio: number,
): CellMetrics {
  ctx.font = fontString(font, font.size);
  const { width, fontBoundingBoxAscent, fontBoundingBoxDescent } = ctx.measureText("W");
  const charHeight = Math.ceil((fontBoundingBoxAscent + fontBoundingBoxDescent) * devicePixelRatio);
  const cellHeight = Math.floor(charHeight * LINE_HEIGHT);
  return {
    cellWidth: Math.max(1, Math.round(width * devicePixelRatio)),
    cellHeight,
    charHeight,
    charTop: Math.round((cellHeight - charHeight) / 2),
  };
}
