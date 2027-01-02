/**
 * What a resize makes of a terminal's lines, as xterm.js does it (src/common/buffer/Buffer.ts and
 * BufferReflow.ts, MIT; see LICENSE), on rows that never change: the renderer shows this while the
 * host's own answer is on its way, and the two have to be the same.
 */
import { CELL_WORDS, NULL_CONTENT, type ScreenRow, widthOf } from "../screen-row";

/** Lines of a terminal, from some line of its history to the bottom of its screen. */
export interface TerminalLines {
  cols: number;
  rows: number;
  lines: readonly ScreenRow[];
  /** The index in `lines` of the screen's first. */
  top: number;
  cursorX: number;
  cursorY: number;
}

/**
 * A line with nothing on it, of any width. It also stands for lines that are not known: what goes on
 * from one is not taken for a part of it.
 */
export const EMPTY_ROW: ScreenRow = {
  cells: new Uint32Array(0),
  combined: null,
  extended: null,
  isWrapped: false,
};

/** The code point and the mark of combined text: what makes a cell more than empty. */
const HAS_CONTENT = 0x3fffff;

/**
 * `before` at another size. Lines too long are wrapped and wrapped ones joined where `rewraps`,
 * which a full-screen program's screen is not: its rows keep their cells past the last column, which
 * show again once there is room. Rows can be shorter than the screen, where the rest is blank.
 */
export function resizeLines(
  before: TerminalLines,
  size: { cols: number; rows: number },
  rewraps: boolean,
): TerminalLines {
  const lines = [...before.lines];
  let { top, cursorY: y } = before;
  let pulled = 0;
  for (let rows = before.rows; rows < size.rows; rows++) {
    if (lines.length >= size.rows + top) continue;
    // With nothing below the cursor, the history comes back.
    if (top > 0 && lines.length <= top + y + pulled + 1) {
      top--;
      pulled++;
    } else lines.push(EMPTY_ROW);
  }
  for (let rows = before.rows; rows > size.rows; rows--) {
    if (lines.length <= size.rows + top) continue;
    if (lines.length > top + y + 1) lines.pop();
    else top++;
  }
  y = Math.min(y, size.rows - 1) + pulled;
  const after = {
    ...size,
    lines,
    top,
    cursorX: Math.min(before.cursorX, size.cols - 1),
    cursorY: y,
  };
  if (!rewraps || size.cols === before.cols) return after;
  return size.cols > before.cols ? widen(after, before.cols) : narrow(after, before.cols);
}

/** Join wrapped lines that fit in fewer rows now. */
function widen(after: TerminalLines, oldCols: number): TerminalLines {
  const { cols, rows } = after;
  let { top, cursorY: y } = after;
  const cursor = top + y;
  const lines: ScreenRow[] = [];
  let end = 0;
  for (let start = 0; start < after.lines.length; start = end) {
    end = start + 1;
    if (after.lines[start] !== EMPTY_ROW) while (after.lines[end]?.isWrapped) end++;
    const wrapped = after.lines.slice(start, end);
    // The program draws the line it is on again itself.
    const isTouched = wrapped.length > 1 && (cursor < start || cursor >= end);
    lines.push(...(isTouched ? withoutEmptyEnd(rewrap(wrapped, oldCols, cols), cols) : wrapped));
  }
  for (let removed = after.lines.length - lines.length; removed > 0; removed--) {
    if (top > 0) {
      top--;
      continue;
    }
    if (y > 0) y--;
    if (lines.length < rows) lines.push(EMPTY_ROW);
  }
  return { ...after, lines, top, cursorY: y };
}

/** Wrap lines that are too long now. */
function narrow(after: TerminalLines, oldCols: number): TerminalLines {
  const { cols, rows } = after;
  let { top, cursorY: y } = after;
  /** How many of the lines there were are kept: some at the bottom make room. */
  let kept = after.lines.length;
  let added = 0;
  const wrappedAt = new Map<number, { end: number; lines: ScreenRow[] }>();
  for (let end = after.lines.length, start = end - 1; end > 0; end = start, start--) {
    while (start > 0 && after.lines[start]!.isWrapped && after.lines[start - 1] !== EMPTY_ROW) {
      start--;
    }
    const wrapped = after.lines.slice(start, end);
    if (wrapped.length === 1 && lengthOf(wrapped[0]!, oldCols) <= cols) continue;
    // The program draws the line it is on again itself. As in xterm.js, where that is moves with
    // the lines added below it.
    if (top + y >= start && top + y < end) continue;
    const lines = rewrap(wrapped, oldCols, cols);
    wrappedAt.set(start, { end, lines });
    const more = lines.length - wrapped.length;
    added += more;
    for (let line = 0; line < more; line++) {
      if (top > 0) {
        if (top < kept + added - rows) top++;
      } else if (y < rows - 1) {
        y++;
        kept--;
      } else top++;
    }
  }
  const lines: ScreenRow[] = [];
  for (let index = 0; index < after.lines.length; index++) {
    const wrapped = wrappedAt.get(index);
    if (!wrapped) {
      if (index < kept) lines.push(after.lines[index]!);
      continue;
    }
    // Of a line cut off at the bottom, the rows it had go and the ones it gets stay.
    const had = wrapped.end - index;
    const keptRows = Math.max(0, Math.min(had, kept - index));
    lines.push(...wrapped.lines.slice(0, keptRows), ...wrapped.lines.slice(had));
    index = wrapped.end - 1;
  }
  return { ...after, lines: lines.map((row) => cropRow(row, cols)), top, cursorY: y };
}

/** A row without its cells past the last column. */
function cropRow(row: ScreenRow, cols: number): ScreenRow {
  if (row.cells.length <= cols * CELL_WORDS) return row;
  const within = <Value>(cells: Map<number, Value> | null) =>
    cells && new Map([...cells].filter(([column]) => column < cols));
  return {
    cells: row.cells.subarray(0, cols * CELL_WORDS),
    combined: within(row.combined),
    extended: within(row.extended),
    isWrapped: row.isWrapped,
  };
}

const contentOf = (row: ScreenRow, column: number): number =>
  row.cells[column * CELL_WORDS] ?? NULL_CONTENT;

/** How many of a row's first `cols` cells there are up to its last character. */
function lengthOf(row: ScreenRow, cols: number): number {
  for (let column = Math.min(cols, row.cells.length / CELL_WORDS) - 1; column >= 0; column--) {
    const content = contentOf(row, column);
    if (content & HAS_CONTENT) return column + widthOf(content);
  }
  return 0;
}

/** The cells of a row that are part of its line, which `next` goes on with. */
function lengthIn(row: ScreenRow, next: ScreenRow | undefined, cols: number): number {
  if (!next) return Math.min(cols, lengthOf(row, cols));
  const last = contentOf(row, cols - 1);
  // A wide character did not fit in the last column.
  const isPadded =
    !(last & HAS_CONTENT) && widthOf(last) === 1 && widthOf(contentOf(next, 0)) === 2;
  return isPadded ? cols - 1 : cols;
}

/** The rows of one line, wrapped at `newCols` instead of `oldCols`. */
function rewrap(wrapped: readonly ScreenRow[], oldCols: number, newCols: number): ScreenRow[] {
  const lengths = wrapped.map((row, index) => lengthIn(row, wrapped[index + 1], oldCols));
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const cells = new Uint32Array(total * CELL_WORDS);
  const combined: [number, string][] = [];
  const extended: [number, NonNullable<ReturnType<NonNullable<ScreenRow["extended"]>["get"]>>][] =
    [];
  let offset = 0;
  for (const [index, row] of wrapped.entries()) {
    const length = lengths[index]!;
    cells.set(row.cells.subarray(0, length * CELL_WORDS), offset * CELL_WORDS);
    for (let at = row.cells.length / CELL_WORDS; at < length; at++) {
      cells[(offset + at) * CELL_WORDS] = NULL_CONTENT;
    }
    for (const [column, text] of row.combined ?? []) {
      if (column < length) combined.push([offset + column, text]);
    }
    for (const [column, attributes] of row.extended ?? []) {
      if (column < length) extended.push([offset + column, attributes]);
    }
    offset += length;
  }
  const rows: ScreenRow[] = [];
  for (let start = 0; start < total || rows.length === 0;) {
    let length = Math.min(newCols, total - start);
    // A wide character goes to the next row whole.
    if (length === newCols && widthOf(cells[(start + length - 1) * CELL_WORDS]!) === 2) length--;
    const within = <Value>(list: readonly [number, Value][]): Map<number, Value> | null => {
      const own = list.filter(([at]) => at >= start && at < start + length);
      return own.length > 0 ? new Map(own.map(([at, value]) => [at - start, value])) : null;
    };
    rows.push({
      cells: cells.subarray(start * CELL_WORDS, (start + length) * CELL_WORDS),
      combined: combined.length > 0 ? within(combined) : null,
      extended: extended.length > 0 ? within(extended) : null,
      isWrapped: rows.length > 0 || wrapped[0]!.isWrapped,
    });
    start += length;
  }
  return rows;
}

function withoutEmptyEnd(rows: ScreenRow[], cols: number): ScreenRow[] {
  let end = rows.length;
  while (end > 1 && lengthOf(rows[end - 1]!, cols) === 0) end--;
  return rows.slice(0, end);
}
