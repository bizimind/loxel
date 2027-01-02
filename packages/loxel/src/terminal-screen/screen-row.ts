/**
 * The rows of a terminal's screen, as the terminal host captures them and the renderer holds them.
 * A cell is three 32-bit words in xterm.js's own layout (src/common/buffer/Constants.ts, MIT), so
 * the host copies them out of its emulator unchanged:
 *
 * - content: the code point (21 bits), whether the cell holds combined text instead, the width (2 bits)
 * - foreground: the color (24 bits), its mode (2 bits), and inverse, bold, underline, blink,
 *   invisible and strikethrough
 * - background: the color, its mode, and italic, dim, whether the cell has extended attributes,
 *   protected and overline
 */

export const CELL_WORDS = 3;

export const CODEPOINT_MASK = 0x1fffff;
export const IS_COMBINED = 0x200000;
export const WIDTH_SHIFT = 22;
/** An empty cell's content: no character, one column wide. */
export const NULL_CONTENT = 1 << WIDTH_SHIFT;

export const COLOR_MASK = 0xffffff;
export const COLOR_MODE_MASK = 0x3000000;
export const COLOR_MODE = {
  default: 0,
  palette16: 0x1000000,
  palette256: 0x2000000,
  rgb: 0x3000000,
};

export const FG = {
  inverse: 0x4000000,
  bold: 0x8000000,
  underline: 0x10000000,
  blink: 0x20000000,
  invisible: 0x40000000,
  strikethrough: 0x80000000,
};
export const BG = {
  italic: 0x4000000,
  dim: 0x8000000,
  extended: 0x10000000,
  protected: 0x20000000,
  overline: 0x40000000,
};

/** An OSC 8 hyperlink. Cells of one link share its `id`. */
export interface CellLink {
  id: number;
  uri: string;
}

/** Attributes only few cells have: the underline's style and color, and a hyperlink. */
export interface ExtendedCell {
  /** In xterm.js's layout: the color and its mode, the underline's style (3 bits at 26). */
  underline: number;
  link: CellLink | null;
}

export interface ScreenRow {
  /** `CELL_WORDS` words for each column. */
  cells: Uint32Array;
  /** The text of the cells marked as combined, by column. */
  combined: Map<number, string> | null;
  /** The extended attributes of the cells marked as having them, by column. */
  extended: Map<number, ExtendedCell> | null;
  /** Whether the row continues the line of the row above. */
  isWrapped: boolean;
}

export const PLAIN: ExtendedCell = { underline: 0, link: null };

export function blankRow(cols: number): ScreenRow {
  const cells = new Uint32Array(cols * CELL_WORDS);
  for (let word = 0; word < cells.length; word += CELL_WORDS) cells[word] = NULL_CONTENT;
  return { cells, combined: null, extended: null, isWrapped: false };
}

export function cloneRow(row: ScreenRow): ScreenRow {
  return {
    cells: row.cells.slice(),
    combined: row.combined && new Map(row.combined),
    extended: row.extended && new Map(row.extended),
    isWrapped: row.isWrapped,
  };
}

export const widthOf = (content: number): number => content >>> WIDTH_SHIFT;

/** The text of the cell at `column`, empty for an empty cell. */
export function cellText(row: ScreenRow, column: number): string {
  const content = row.cells[column * CELL_WORDS]!;
  if (content & IS_COMBINED) return row.combined?.get(column) ?? "";
  const code = content & CODEPOINT_MASK;
  return code === 0 ? "" : String.fromCodePoint(code);
}

export const isSameExtended = (a: ExtendedCell, b: ExtendedCell): boolean =>
  a === b ||
  (a.underline === b.underline && a.link?.id === b.link?.id && a.link?.uri === b.link?.uri);

/** Whether the cells of two rows at `column` are the same in every respect. */
export function isSameCell(a: ScreenRow, b: ScreenRow, column: number): boolean {
  const word = column * CELL_WORDS;
  const content = a.cells[word]!;
  const background = a.cells[word + 2]!;
  if (
    content !== b.cells[word] ||
    a.cells[word + 1] !== b.cells[word + 1] ||
    background !== b.cells[word + 2]
  ) {
    return false;
  }
  if (content & IS_COMBINED && a.combined?.get(column) !== b.combined?.get(column)) return false;
  return (
    !(background & BG.extended) ||
    isSameExtended(a.extended?.get(column) ?? PLAIN, b.extended?.get(column) ?? PLAIN)
  );
}

export function isSameRow(a: ScreenRow, b: ScreenRow): boolean {
  if (a === b) return true;
  if (a.isWrapped !== b.isWrapped || a.cells.length !== b.cells.length) return false;
  const { cells } = a;
  const other = b.cells;
  for (let word = 0; word < cells.length; word++) if (cells[word] !== other[word]) return false;
  if (!a.combined && !a.extended && !b.combined && !b.extended) return true;
  for (const column of [...(a.combined?.keys() ?? []), ...(a.extended?.keys() ?? [])]) {
    if (!isSameCell(a, b, column)) return false;
  }
  return true;
}

const mix = (hash: number, value: number): number => Math.imul(hash ^ value, 0x01000193) >>> 0;

function mixText(hash: number, text: string): number {
  let mixed = hash;
  for (let unit = 0; unit < text.length; unit++) mixed = mix(mixed, text.charCodeAt(unit));
  return mixed;
}

/** A row's checksum, the same on both sides for the same row. */
export function rowChecksum(row: ScreenRow): number {
  const { cells, combined, extended } = row;
  let hash = row.isWrapped ? 0x811c9dc4 : 0x811c9dc5;
  for (let word = 0; word < cells.length; word++) {
    // `mix`, written out: this is the hot loop.
    hash = Math.imul(hash ^ cells[word]!, 0x01000193);
    hash ^= hash >>> 15;
  }
  hash >>>= 0;
  if (!combined && !extended) return hash;
  const cols = cells.length / CELL_WORDS;
  for (let column = 0; column < cols; column++) {
    const word = column * CELL_WORDS;
    if (cells[word]! & IS_COMBINED) hash = mixText(hash, combined?.get(column) ?? "");
    if (cells[word + 2]! & BG.extended) {
      const { underline, link } = extended?.get(column) ?? PLAIN;
      hash = mix(hash, underline);
      if (link) hash = mixText(mix(hash, link.id), link.uri);
    }
  }
  return hash;
}

/** The ranges of characters two columns wide, for a guess both sides make alike. */
const WIDE: readonly (readonly [number, number])[] = [
  [0x1100, 0x115f],
  [0x2e80, 0x303e],
  [0x3041, 0xa4cf],
  [0xac00, 0xd7a3],
  [0xf900, 0xfaff],
  [0xfe30, 0xfe6f],
  [0xff00, 0xff60],
  [0xffe0, 0xffe6],
  [0x20000, 0x3fffd],
];

/**
 * Whether a character is probably two columns wide. The wire format leaves the width out where this
 * is right, so it need not agree with the emulator, but both sides must run the same version of it:
 * changing it changes the format.
 */
export function looksWide(code: number): boolean {
  if (code < 0x1100) return false;
  for (const [first, last] of WIDE) if (code >= first && code <= last) return true;
  return false;
}
