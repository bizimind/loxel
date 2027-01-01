/**
 * What the user selected in a terminal, by line number, so that it stays on its text as output
 * scrolls. Words and lines are selected whole and extend whole, as in xterm.js.
 */
import { CELL_WORDS, type ScreenRow, widthOf } from "@/terminal-screen/screen-row";
import { type CellPosition, rowText, type TextRange } from "@/terminal-screen/screen-text";

/** Characters that end a word. */
const WORD_SEPARATORS = " ()[]{}',\"`";

export type RowAt = (line: number) => ScreenRow | null;
type Unit = "character" | "word" | "line";

const isBefore = (a: CellPosition, b: CellPosition): boolean =>
  a.line < b.line || (a.line === b.line && a.column < b.column);

interface Span {
  start: CellPosition;
  end: CellPosition;
}

export class Selection {
  private anchor: Span | null = null;
  private head: Span | null = null;
  private unit: Unit = "character";
  private isBlock = false;

  /** Start over at a cell; with two clicks on its word, with three on its line. */
  start(at: CellPosition, clicks: number, isBlock: boolean, rowAt: RowAt): void {
    this.unit = clicks >= 3 ? "line" : clicks === 2 ? "word" : "character";
    this.isBlock = isBlock && this.unit === "character";
    this.anchor = this.spanAt(at, rowAt);
    this.head = this.anchor;
  }

  /** Move the end the pointer drags to a cell. */
  extend(at: CellPosition, rowAt: RowAt): void {
    if (!this.anchor) this.start(at, 1, false, rowAt);
    else this.head = this.spanAt(at, rowAt);
  }

  /** Select from one cell's edge to another's. */
  selectRange(start: CellPosition, end: CellPosition): void {
    this.unit = "character";
    this.isBlock = false;
    this.anchor = { start, end: start };
    this.head = { start: end, end };
  }

  /** Whether a cell is in what is selected. */
  includes({ line, column }: CellPosition, cols: number): boolean {
    const columns = this.columnsIn(line, cols);
    return columns !== null && column >= columns[0] && column < columns[1];
  }

  clear(): void {
    this.anchor = null;
    this.head = null;
  }

  /** Lines before `first` are gone. */
  trim(first: number): void {
    const { range } = this;
    if (range && range.end.line < first) this.clear();
  }

  /** What is selected, or null for nothing. */
  get range(): TextRange | null {
    const { anchor, head, isBlock } = this;
    if (!anchor || !head) return null;
    if (isBlock) {
      const columns = [anchor.start.column, head.start.column].toSorted((a, b) => a - b);
      if (columns[0] === columns[1]) return null;
      const lines = [anchor.start.line, head.start.line].toSorted((a, b) => a - b);
      return {
        start: { line: lines[0]!, column: columns[0]! },
        end: { line: lines[1]!, column: columns[1]! },
        isBlock,
      };
    }
    const start = isBefore(head.start, anchor.start) ? head.start : anchor.start;
    const end = isBefore(anchor.end, head.end) ? head.end : anchor.end;
    return isBefore(start, end) ? { start, end, isBlock } : null;
  }

  /** The columns selected of a line, end excluded. */
  columnsIn(line: number, cols: number): [number, number] | null {
    const { range } = this;
    if (!range || line < range.start.line || line > range.end.line) return null;
    if (range.isBlock) return [range.start.column, range.end.column];
    const from = line === range.start.line ? range.start.column : 0;
    const to = line === range.end.line ? range.end.column : cols;
    return from < to ? [from, to] : null;
  }

  private spanAt(at: CellPosition, rowAt: RowAt): Span {
    if (this.unit === "line") return lineSpan(at.line, rowAt);
    if (this.unit === "word") return wordSpan(at, rowAt);
    return { start: at, end: at };
  }
}

/** The whole of a line with the rows it wraps onto. */
function lineSpan(line: number, rowAt: RowAt): Span {
  let first = line;
  while (rowAt(first)?.isWrapped && rowAt(first - 1)) first--;
  let last = line;
  while (rowAt(last + 1)?.isWrapped) last++;
  const cols = (rowAt(last)?.cells.length ?? 0) / CELL_WORDS;
  return { start: { line: first, column: 0 }, end: { line: last, column: cols } };
}

/** The word at a cell, across the rows its line wraps onto; a run of spaces is a word too. */
function wordSpan(at: CellPosition, rowAt: RowAt): Span {
  const { start: first, end: last } = lineSpan(at.line, rowAt);
  const cells: CellPosition[] = [];
  let text = "";
  for (let line = first.line; line <= last.line; line++) {
    const row = rowAt(line);
    if (!row) continue;
    const isContinued = line < last.line;
    const { text: part, columns } = rowText(row);
    text += part;
    for (const column of columns) cells.push({ line, column });
    if (!isContinued) continue;
    for (
      let column = (columns.at(-1) ?? -1) + 1;
      column < row.cells.length / CELL_WORDS;
      column++
    ) {
      text += " ";
      cells.push({ line, column });
    }
  }
  const index = cells.findLastIndex((cell) => !isBefore(at, cell));
  const char = text[index];
  const hit = cells[index];
  // Past the end of the text there is nothing to select.
  if (char === undefined || hit?.line !== at.line || at.column >= endOf(hit, rowAt)) {
    return { start: at, end: at };
  }
  // A separator goes with the word it touches.
  const kind = kindOf(char) === "space" ? "space" : "word";
  let [from, to] = [index, index];
  while (from > 0 && kindOf(text[from - 1]!) === kind) from--;
  while (to < text.length - 1 && kindOf(text[to + 1]!) === kind) to++;
  const end = cells[to]!;
  return { start: cells[from]!, end: { line: end.line, column: endOf(end, rowAt) } };
}

/** The column after a character's cell, or cells. */
function endOf({ line, column }: CellPosition, rowAt: RowAt): number {
  const content = rowAt(line)?.cells[column * CELL_WORDS] ?? 0;
  return column + Math.max(1, widthOf(content));
}

function kindOf(char: string): "space" | "separator" | "word" {
  if (char === " ") return "space";
  return WORD_SEPARATORS.includes(char) ? "separator" : "word";
}
