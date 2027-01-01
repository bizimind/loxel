/**
 * Turns the rows a terminal shows into what a GPU backend draws: a glyph and two colors for each
 * cell, and the underlines, which few cells have, in a list of their own.
 */
import {
  BG,
  CELL_WORDS,
  cellText,
  CODEPOINT_MASK,
  COLOR_MODE,
  COLOR_MODE_MASK,
  FG,
  IS_COMBINED,
  NULL_CONTENT,
  type ScreenRow,
  widthOf,
} from "@/terminal-screen/screen-row";

import { type CellColors, type CellMark, type ColorResolver, isShape } from "./cell-colors";
import { type GlyphAtlas, LETTERS_END, NO_GLYPH, STYLE } from "./glyph-atlas";

/** Words of a cell as a backend takes it: its glyph, then the text's and the background's color. */
export const PAINTED_WORDS = 3;
/** Set on a glyph that must not reach into the cell on its left, whose background differs. */
export const CLIP_LEFT = 0x80000000;
/** Words of an underline: the cell's column and row, its glyph and its color. */
export const UNDERLINE_WORDS = 3;

/** The content word of a cell with one letter is this and its code. */
const ONE_COLUMN = NULL_CONTENT;
const FIRST_LETTER = 0x20;
const OPAQUE = 0xff;
const DIM = 0x80;

/** What a row shows beyond its cells. */
export interface RowMarks {
  /** Columns of the selection, end excluded. */
  selection: readonly [number, number] | null;
  /** Columns of search matches, ends excluded. */
  matches: readonly (readonly [number, number])[];
  /** The columns a block cursor covers, end excluded. */
  cursor: readonly [number, number] | null;
}

export const NO_MARKS: RowMarks = { selection: null, matches: [], cursor: null };

/** Which column's cell to draw in each place, for a row with right-to-left text. */
export interface RowOrder {
  readonly visualToLogical: readonly number[];
  /** Brackets to mirror, by column. */
  readonly mirrored: ReadonlyMap<number, string>;
}

function markOf(marks: RowMarks, column: number): CellMark {
  const { selection, matches, cursor } = marks;
  if (cursor && column >= cursor[0] && column < cursor[1]) return "cursor";
  for (const [start, end] of matches) if (column >= start && column < end) return "match";
  if (selection && column >= selection[0] && column < selection[1]) return "selected";
  return "none";
}

const packColor = (color: number, alpha: number): number =>
  // Red in the lowest byte, as the shaders unpack it.
  (((color >> 16) & 0xff) | (color & 0xff00) | ((color & 0xff) << 16) | (alpha << 24)) >>> 0;

const styleOf = (foreground: number, background: number): number =>
  (foreground & FG.bold ? STYLE.bold : 0) |
  (background & BG.italic ? STYLE.italic : 0) |
  (foreground & FG.strikethrough ? STYLE.strikethrough : 0) |
  (background & BG.overline ? STYLE.overline : 0);

export interface PaintTarget {
  /** `PAINTED_WORDS` for each cell of the screen. */
  cells: Uint32Array;
  /** `UNDERLINE_WORDS` for each underlined cell of a row. */
  underlines: number[][];
}

/** Paint `row` as line `y` of `target`, `cols` cells wide. */
export function paintRow(
  target: PaintTarget,
  row: ScreenRow,
  y: number,
  cols: number,
  atlas: GlyphAtlas,
  colors: ColorResolver,
  marks: RowMarks = NO_MARKS,
  order?: RowOrder,
): void {
  const { cells } = target;
  const source = row.cells;
  const sourceCols = Math.min(cols, source.length / CELL_WORDS);
  const hasMarks = marks !== NO_MARKS;
  const underlines: number[] = [];
  let at = y * cols * PAINTED_WORDS;
  // The colors of the last cell, which the next one mostly shares.
  let lastForeground = -1;
  let lastBackground = -1;
  let lastMark: CellMark = "none";
  let wasShape = false;
  let resolved: CellColors = { foreground: 0, background: -1, isDim: false };
  let leftBackground = -1;
  for (let place = 0; place < cols; place++, at += PAINTED_WORDS) {
    const column = order ? (order.visualToLogical[place] ?? place) : place;
    if (column >= sourceCols) {
      cells[at] = NO_GLYPH;
      cells[at + 1] = 0;
      cells[at + 2] = 0;
      leftBackground = -1;
      continue;
    }
    const word = column * CELL_WORDS;
    const content = source[word]!;
    let foreground = source[word + 1]!;
    let background = source[word + 2]!;
    let code = content & CODEPOINT_MASK;
    const isCombined = (content & IS_COMBINED) !== 0;
    const mirrored = order?.mirrored.get(column);
    if (mirrored) code = mirrored.codePointAt(0)!;
    const mark = hasMarks ? markOf(marks, column) : "none";
    const shape = isShape(code);
    if (
      foreground !== lastForeground ||
      background !== lastBackground ||
      mark !== lastMark ||
      shape !== wasShape
    ) {
      resolved = colors.resolve(foreground, background, code, mark);
      lastForeground = foreground;
      lastBackground = background;
      lastMark = mark;
      wasShape = shape;
    }
    if (mark === "cursor") {
      // Text under the cursor is drawn plain.
      foreground = 0;
      background &= BG.extended;
    }
    const { foreground: textColor, background: fill } = resolved;
    cells[at + 2] = fill < 0 ? 0 : packColor(fill, OPAQUE);
    let glyph: number = NO_GLYPH;
    const isShown = !(foreground & FG.invisible);
    let style = styleOf(foreground, background);
    if (isShown && (code !== 0 || isCombined)) {
      if (style >= STYLE.strikethrough && widthOf(content) === 2) style += STYLE.wide;
      if (isCombined && !mirrored) {
        glyph = atlas.textGlyph(row.combined?.get(column) ?? "", style, textColor);
      } else if (code !== 0x20 || style >= STYLE.strikethrough) {
        glyph = atlas.glyph(code, style, textColor);
      }
      cells[at + 1] = packColor(textColor, resolved.isDim ? DIM : OPAQUE);
      if (glyph !== NO_GLYPH && fill !== leftBackground) glyph = (glyph | CLIP_LEFT) >>> 0;
      if (foreground & FG.underline || (background & BG.extended && row.extended?.has(column))) {
        underline(underlines, row, column, place, y, textColor, resolved, atlas, colors, style);
      }
    }
    cells[at] = glyph;
    leftBackground = fill;
    if (hasMarks || order || shape || !isShown || style >= STYLE.strikethrough) continue;
    if (foreground & FG.underline || background & BG.extended) continue;
    // Most cells are plain letters that look as this one does: all that differs is their glyph.
    const letters = atlas.letters(style, textColor);
    const text = packColor(textColor, resolved.isDim ? DIM : OPAQUE);
    const back = fill < 0 ? 0 : packColor(fill, OPAQUE);
    for (let next = word + CELL_WORDS; place + 1 < sourceCols; next += CELL_WORDS) {
      const letter = source[next]! - ONE_COLUMN;
      if (letter < FIRST_LETTER || letter >= LETTERS_END) break;
      if (source[next + 1] !== foreground || source[next + 2] !== background) break;
      const known = letters[letter]!;
      place++;
      at += PAINTED_WORDS;
      cells[at] = known >= 0 ? known : atlas.glyph(letter, style, textColor);
      cells[at + 1] = text;
      cells[at + 2] = back;
    }
  }
  target.underlines[y] = underlines;
}

/** Add the underline of a cell, if it has one, to `list`. */
function underline(
  list: number[],
  row: ScreenRow,
  column: number,
  place: number,
  y: number,
  textColor: number,
  { isDim, background }: CellColors,
  atlas: GlyphAtlas,
  colors: ColorResolver,
  style: number,
): void {
  const word = column * CELL_WORDS;
  const extended = row.cells[word + 2]! & BG.extended ? (row.extended?.get(column) ?? null) : null;
  const isUnderlined = (row.cells[word + 1]! & FG.underline) !== 0;
  const shape = extended ? (extended.underline >>> 26) & 7 : 0;
  // A hyperlink is underlined with dashes, whatever its text is.
  const kind = extended?.link ? 5 : isUnderlined ? Math.max(1, shape) : 0;
  if (kind === 0) return;
  const { cellWidth } = atlas.metrics;
  const line = Math.max(1, Math.floor((atlas.font.size * atlas.devicePixelRatio) / 15));
  const offset = kind === 4 ? (place * cellWidth) % (line * 2) : 0;
  const columns = Math.max(1, widthOf(row.cells[word]!));
  const behind = background < 0 ? colors.background : background;
  const text = cellText(row, column) || " ";
  const glyph = atlas.underlineGlyph(text, style, columns, kind, offset, behind);
  if (glyph === NO_GLYPH) return;
  let own = extended?.underline ?? 0;
  const mode = own & COLOR_MODE_MASK;
  const isPalette = mode === COLOR_MODE.palette16 || mode === COLOR_MODE.palette256;
  // Bright under bold text, as the text itself is.
  if (isPalette && (own & 0xff) < 8 && style & STYLE.bold) own += 8;
  const color = colors.colorOf(own, -1);
  const strength = isDim && color < 0 ? DIM : OPAQUE;
  list.push(place | (y << 16), glyph, packColor(color < 0 ? textColor : color, strength));
}
