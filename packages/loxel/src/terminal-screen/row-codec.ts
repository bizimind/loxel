/**
 * How rows travel: a row's cells as text and styles, or as the cells that differ from a row the
 * receiver has. Styles are numbered as they first appear in a message, so a message needs nothing
 * from the ones before it but the rows it builds on.
 *
 * A row is a run of these, up to `end`; printable ASCII and UTF-8 characters stand for themselves,
 * in the current style:
 */
import type { ByteReader, ByteWriter } from "./byte-stream";
import {
  BG,
  blankRow,
  CELL_WORDS,
  type CellLink,
  cloneRow,
  CODEPOINT_MASK,
  COLOR_MODE_MASK,
  type ExtendedCell,
  IS_COMBINED,
  isSameCell,
  isSameExtended,
  looksWide,
  NULL_CONTENT,
  PLAIN,
  type ScreenRow,
  WIDTH_SHIFT,
  widthOf,
} from "./screen-row";

const OP = {
  /** The rest of the row stays as it is. */
  end: 0x00,
  /** `n` cells stay as they are. */
  skip: 0x01,
  /** Style `n`; the next unused number defines one. */
  style: 0x02,
  /** The last cell `n` more times. */
  repeat: 0x03,
  /** Empty cells up to the end of the row, which ends it. */
  clear: 0x04,
  /** A cell by its content word, for what the other forms cannot say. */
  raw: 0x05,
  /** A cell of combined text: its width, then the text. */
  combined: 0x06,
  /** `n` empty cells. */
  empty: 0x08,
} as const;

/** Bits of a style's first byte: which of its parts follow. */
const STYLE = {
  foreground: 1,
  background: 2,
  underline: 4,
  link: 8,
  /** The colors are whole words. */
  words: 16,
} as const;

const FIRST_PRINTABLE = 0x20;
const DELETE = 0x7f;
/** Unchanged cells worth skipping: fewer cost less to send again. */
const MIN_SKIP = 3;
const MIN_REPEAT = 4;

/** Numbers the styles of one message, in the order they are first used; 0 is the default style. */
export class StyleTable {
  private count = 1;
  private foregrounds: number[] = [0];
  private backgrounds: number[] = [0];
  private extended: ExtendedCell[] = [PLAIN];
  /** Open addressing: slots hold a style's number, valid for `stamp`'s message. */
  private slots = new Int32Array(1024);
  private stamps = new Int32Array(1024);
  private stamp = 1;

  reset(): void {
    this.count = 1;
    this.stamp++;
  }

  /** The number of a style, and whether it is new to the message. */
  number(foreground: number, background: number, extended: ExtendedCell): number {
    if (foreground === 0 && background === 0 && extended === PLAIN) return 0;
    if (this.count * 2 > this.slots.length) this.grow();
    let slot = this.slotOf(foreground, background, extended);
    while (this.stamps[slot] === this.stamp) {
      const known = this.slots[slot]!;
      if (
        this.foregrounds[known] === foreground &&
        this.backgrounds[known] === background &&
        isSameExtended(this.extended[known]!, extended)
      ) {
        return known;
      }
      slot = (slot + 1) & (this.slots.length - 1);
    }
    const added = this.count++;
    this.foregrounds[added] = foreground;
    this.backgrounds[added] = background;
    this.extended[added] = extended;
    this.slots[slot] = added;
    this.stamps[slot] = this.stamp;
    return added;
  }

  get size(): number {
    return this.count;
  }

  private slotOf(foreground: number, background: number, extended: ExtendedCell): number {
    let hash = Math.imul(foreground, 0x9e3779b1) ^ Math.imul(background, 0x85ebca77);
    hash ^= Math.imul(extended.underline + (extended.link?.id ?? 0), 0xc2b2ae3d);
    hash ^= hash >>> 15;
    return hash & (this.slots.length - 1);
  }

  private grow(): void {
    const size = this.slots.length * 4;
    this.slots = new Int32Array(size);
    this.stamps = new Int32Array(size);
    this.stamp = 1;
    for (let style = 1; style < this.count; style++) {
      let slot = this.slotOf(
        this.foregrounds[style]!,
        this.backgrounds[style]!,
        this.extended[style]!,
      );
      while (this.stamps[slot] === this.stamp) slot = (slot + 1) & (size - 1);
      this.slots[slot] = style;
      this.stamps[slot] = this.stamp;
    }
  }
}

/**
 * Whether `writeColor` keeps all of a color word. xterm.js leaves parts of an earlier color in some,
 * which mean nothing, but the two sides compare whole words.
 */
function isPlainColor(word: number): boolean {
  const mode = word & COLOR_MODE_MASK;
  if (mode === COLOR_MODE_MASK) return true;
  return (word & (mode === 0 ? 0xffffff : 0xffff00)) === 0;
}

/** A color word: its flags and mode in a byte, then as much of the color as the mode uses. */
function writeColor(out: ByteWriter, word: number): void {
  out.byte(word >>> 24);
  const mode = word & COLOR_MODE_MASK;
  if (mode === 0) return;
  if (mode === COLOR_MODE_MASK) {
    out.byte((word >>> 16) & 0xff);
    out.byte((word >>> 8) & 0xff);
  }
  out.byte(word & 0xff);
}

function readColor(input: ByteReader): number {
  const high = input.byte() * 0x1000000;
  const mode = high & COLOR_MODE_MASK;
  if (mode === 0) return high;
  if (mode === COLOR_MODE_MASK) {
    return high + ((input.byte() << 16) | (input.byte() << 8) | input.byte());
  }
  return high + input.byte();
}

function writeStyle(
  out: ByteWriter,
  foreground: number,
  background: number,
  { underline, link }: ExtendedCell,
): void {
  const isPlain = isPlainColor(foreground) && isPlainColor(background);
  out.byte(
    (foreground ? STYLE.foreground : 0) |
      (background ? STYLE.background : 0) |
      (underline ? STYLE.underline : 0) |
      (link ? STYLE.link : 0) |
      (isPlain ? 0 : STYLE.words),
  );
  const write = (word: number) => (isPlain ? writeColor(out, word) : out.uint32(word));
  if (foreground) write(foreground);
  if (background) write(background);
  if (underline) out.uint32(underline);
  if (link) {
    out.varint(link.id);
    out.text(link.uri);
  }
}

/** Writes rows of one message. */
export class RowEncoder {
  private readonly styles = new StyleTable();
  private current = 0;

  constructor(private readonly out: ByteWriter) {}

  /** Start a message. */
  reset(): void {
    this.styles.reset();
    this.current = 0;
  }

  /** Write `row`'s cells, only those that differ from `base` if given, a row as wide. */
  encode(row: ScreenRow, base: ScreenRow | null): void {
    const { out } = this;
    const { cells } = row;
    const cols = cells.length / CELL_WORDS;
    const clearFrom = this.trailingEmpty(row, cols);
    let column = 0;
    while (column < cols) {
      if (base) {
        let same = column;
        while (same < cols && isSameCell(row, base, same)) same++;
        if (same === cols) break;
        if (same - column >= MIN_SKIP) {
          out.byte(OP.skip);
          out.varint(same - column);
          column = same;
        }
      }
      const word = column * CELL_WORDS;
      const content = cells[word]!;
      this.style(row, column, word);
      if (column >= clearFrom) {
        out.byte(OP.clear);
        return;
      }
      if (content === NULL_CONTENT) {
        const run = this.runLength(row, column, cols, base);
        out.byte(OP.empty);
        out.varint(run);
        column += run;
        continue;
      }
      const isWide = this.cell(row, column, cols, content);
      column += isWide ? 2 : 1;
      if (isWide || content & IS_COMBINED) continue;
      const letters = this.letters(row, column, clearFrom, base);
      if (letters > 0) {
        column += letters;
        continue;
      }
      const repeats = this.runLength(row, column - 1, cols, base) - 1;
      if (repeats >= MIN_REPEAT) {
        out.byte(OP.repeat);
        out.varint(repeats);
        column += repeats;
      }
    }
    out.byte(OP.end);
  }

  /** The column from which the row holds only empty cells of one style. */
  private trailingEmpty({ cells }: ScreenRow, cols: number): number {
    const last = (cols - 1) * CELL_WORDS;
    const foreground = cells[last + 1];
    const background = cells[last + 2]!;
    if (background & BG.extended) return cols;
    let from = cols;
    while (from > 0) {
      const word = (from - 1) * CELL_WORDS;
      if (
        cells[word] !== NULL_CONTENT ||
        cells[word + 1] !== foreground ||
        cells[word + 2] !== background
      ) {
        break;
      }
      from--;
    }
    return from;
  }

  /** How many cells from `column` on are alike, stopping at a stretch worth skipping. */
  private runLength(row: ScreenRow, column: number, cols: number, base: ScreenRow | null): number {
    const { cells } = row;
    const word = column * CELL_WORDS;
    const content = cells[word];
    const foreground = cells[word + 1];
    const background = cells[word + 2]!;
    if (background & BG.extended) return 1;
    let end = column + 1;
    let unchanged = 0;
    while (end < cols) {
      const next = end * CELL_WORDS;
      if (
        cells[next] !== content ||
        cells[next + 1] !== foreground ||
        cells[next + 2] !== background
      ) {
        break;
      }
      unchanged = base && isSameCell(row, base, end) ? unchanged + 1 : 0;
      end++;
      if (unchanged > 8) return end - unchanged - column;
    }
    return end - column;
  }

  /**
   * Write the plain letters that follow in the style of the one before `column`, and return how many.
   * Most cells of most screens are these, so they skip everything the others need looked at. Stops
   * where a run or unchanged cells may start.
   */
  private letters(row: ScreenRow, column: number, end: number, base: ScreenRow | null): number {
    const { cells } = row;
    const { out } = this;
    let word = column * CELL_WORDS;
    const foreground = cells[word - 2]!;
    const background = cells[word - 1]!;
    if (background & BG.extended) return 0;
    let at = column;
    for (; at < end; at++, word += CELL_WORDS) {
      const content = cells[word]!;
      const code = content - NULL_CONTENT;
      if (
        code < FIRST_PRINTABLE ||
        code >= DELETE ||
        content === cells[word - CELL_WORDS] ||
        cells[word + 1] !== foreground ||
        cells[word + 2] !== background ||
        (base !== null && isSameCell(row, base, at))
      ) {
        break;
      }
      out.byte(code);
    }
    return at - column;
  }

  private style(row: ScreenRow, column: number, word: number): void {
    const foreground = row.cells[word + 1]!;
    const background = row.cells[word + 2]!;
    const extended = background & BG.extended ? (row.extended?.get(column) ?? PLAIN) : PLAIN;
    const known = this.styles.size;
    const style = this.styles.number(foreground, background, extended);
    if (style === this.current) return;
    this.current = style;
    this.out.byte(OP.style);
    this.out.varint(style);
    if (style === known) writeStyle(this.out, foreground, background, extended);
  }

  /** Write a cell that holds a character; returns whether its second column was covered too. */
  private cell(row: ScreenRow, column: number, cols: number, content: number): boolean {
    const { out } = this;
    if (content & IS_COMBINED) {
      const width = widthOf(content);
      const isWide = width === 2 && this.isSpacer(row, column + 1, cols);
      // A wide cell without its spacer is written with width 3.
      out.byte(OP.combined);
      out.byte(width === 2 && !isWide ? 3 : width);
      out.varint(content & CODEPOINT_MASK);
      out.text(row.combined?.get(column) ?? "");
      return isWide;
    }
    const code = content & CODEPOINT_MASK;
    const width = widthOf(content);
    const isPlain = code >= FIRST_PRINTABLE && code !== DELETE && !(code >= 0x80 && code < 0xa0);
    const isSurrogate = code >= 0xd800 && code < 0xe000;
    if (isPlain && !isSurrogate) {
      const guess = looksWide(code) ? 2 : 1;
      if (width === guess && (width === 1 || this.isSpacer(row, column + 1, cols))) {
        out.codePoint(code);
        return width === 2;
      }
    }
    out.byte(OP.raw);
    out.varint(content);
    return false;
  }

  /** Whether the cell at `column` is the second half of a wide one in the style before it. */
  private isSpacer({ cells, extended }: ScreenRow, column: number, cols: number): boolean {
    if (column >= cols) return false;
    const word = column * CELL_WORDS;
    return (
      cells[word] === 0 &&
      cells[word + 1] === cells[word - 2] &&
      cells[word + 2] === cells[word - 1] &&
      (!(cells[word + 2]! & BG.extended) ||
        isSameExtended(extended?.get(column) ?? PLAIN, extended?.get(column - 1) ?? PLAIN))
    );
  }
}

/** Reads the rows of one message. */
export class RowDecoder {
  private readonly foregrounds: number[] = [0];
  private readonly backgrounds: number[] = [0];
  private readonly extended: ExtendedCell[] = [PLAIN];
  private current = 0;

  constructor(private readonly input: ByteReader) {}

  /** The next row, `cols` wide: a new one built on `base`, or on an empty row. */
  decode(cols: number, base: ScreenRow | null, isWrapped: boolean): ScreenRow {
    const { input } = this;
    const row = base ? cloneRow(base) : blankRow(cols);
    row.isWrapped = isWrapped;
    let column = 0;
    /** The content word of the last cell written. */
    let last = NULL_CONTENT;
    for (;;) {
      let op = input.byte();
      // Letters in one style, which most of a row is.
      if (op >= FIRST_PRINTABLE && op < DELETE && !row.combined && !row.extended) {
        const { cells } = row;
        const foreground = this.foregrounds[this.current]!;
        const background = this.backgrounds[this.current]!;
        if (!(background & BG.extended)) {
          do {
            if (column >= cols) throw new Error("A row is wider than its screen");
            const word = column++ * CELL_WORDS;
            last = op + NULL_CONTENT;
            cells[word] = last;
            cells[word + 1] = foreground;
            cells[word + 2] = background;
            op = input.byte();
          } while (op >= FIRST_PRINTABLE && op < DELETE);
        }
      }
      if (op >= FIRST_PRINTABLE) {
        const code = op < 0x80 ? op : input.codePoint(op);
        const isWide = looksWide(code);
        last = code | ((isWide ? 2 : 1) << WIDTH_SHIFT);
        this.put(row, cols, column++, last);
        if (isWide) this.put(row, cols, column++, 0);
        continue;
      }
      switch (op) {
        case OP.end:
          return row;
        case OP.skip:
          column += input.varint();
          break;
        case OP.style:
          this.current = input.varint();
          if (this.current === this.foregrounds.length) this.readStyle();
          else if (this.current > this.foregrounds.length) throw new Error("Unknown style");
          break;
        case OP.repeat:
          for (let left = input.varint(); left > 0; left--) this.put(row, cols, column++, last);
          break;
        case OP.clear:
          while (column < cols) this.put(row, cols, column++, NULL_CONTENT);
          return row;
        case OP.empty:
          for (let left = input.varint(); left > 0; left--) {
            this.put(row, cols, column++, NULL_CONTENT);
          }
          break;
        case OP.raw:
          last = input.varint();
          this.put(row, cols, column++, last);
          break;
        case OP.combined: {
          const width = input.byte();
          last = (input.varint() | IS_COMBINED | (Math.min(width, 2) << WIDTH_SHIFT)) >>> 0;
          const text = input.text();
          this.put(row, cols, column, last);
          (row.combined ??= new Map()).set(column++, text);
          if (width === 2) this.put(row, cols, column++, 0);
          break;
        }
        default:
          throw new Error(`Unknown cell code ${op}`);
      }
    }
  }

  private put(row: ScreenRow, cols: number, column: number, content: number): void {
    if (column >= cols) throw new Error("A row is wider than its screen");
    const word = column * CELL_WORDS;
    const background = this.backgrounds[this.current]!;
    row.cells[word] = content;
    row.cells[word + 1] = this.foregrounds[this.current]!;
    row.cells[word + 2] = background;
    row.combined?.delete(column);
    if (background & BG.extended) {
      (row.extended ??= new Map()).set(column, this.extended[this.current]!);
    } else row.extended?.delete(column);
  }

  private readStyle(): void {
    const { input } = this;
    const parts = input.byte();
    const read = () => (parts & STYLE.words ? input.uint32() : readColor(input));
    this.foregrounds.push(parts & STYLE.foreground ? read() : 0);
    this.backgrounds.push(parts & STYLE.background ? read() : 0);
    const underline = parts & STYLE.underline ? input.uint32() : 0;
    const link: CellLink | null =
      parts & STYLE.link ? { id: input.varint(), uri: input.text() } : null;
    this.extended.push(underline || link ? { underline, link } : PLAIN);
  }
}
