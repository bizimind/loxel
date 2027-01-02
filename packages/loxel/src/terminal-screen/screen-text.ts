/** The text of rows: for copying a selection, finding matches and links, and screen readers. */
import { z } from "zod";

import {
  cellText,
  CELL_WORDS,
  CODEPOINT_MASK,
  IS_COMBINED,
  type ScreenRow,
  widthOf,
} from "./screen-row";

/** A cell by its line's number and its column. */
export const CellPositionSchema = z.object({
  line: z.number().int().nonnegative(),
  column: z.number().int().nonnegative(),
});
export type CellPosition = z.infer<typeof CellPositionSchema>;

/** Cells from `start` up to `end`, whose column is excluded; a block has the same columns in each line. */
export const TextRangeSchema = z.object({
  start: CellPositionSchema,
  end: CellPositionSchema,
  isBlock: z.boolean(),
});
export type TextRange = z.infer<typeof TextRangeSchema>;

export interface RowText {
  text: string;
  /** The column each UTF-16 unit of `text` is in. */
  columns: number[];
}

/** The text of a row's cells from column `from` up to `to`; empty cells at the end are left out. */
export function rowText(row: ScreenRow, from = 0, to = row.cells.length / CELL_WORDS): RowText {
  const { cells } = row;
  let end = Math.min(to, cells.length / CELL_WORDS);
  while (end > from && (cells[(end - 1) * CELL_WORDS]! & (CODEPOINT_MASK | IS_COMBINED)) === 0)
    end--;
  let text = "";
  const columns: number[] = [];
  for (let column = from; column < end; column++) {
    const content = cells[column * CELL_WORDS]!;
    // The second half of a wide character.
    if (widthOf(content) === 0 && (content & (CODEPOINT_MASK | IS_COMBINED)) === 0) continue;
    const char = cellText(row, column) || " ";
    text += char;
    for (let unit = 0; unit < char.length; unit++) columns.push(column);
  }
  return { text, columns };
}

/**
 * Puts together the text to copy for a range, as xterm.js copies it, from its rows in order: a wrapped
 * line is one line, and no-break spaces are plain ones.
 */
export class RangeText {
  private readonly lines: string[] = [];
  /** The row before, whose trailing cells count as spaces if its line goes on. */
  private before: { row: ScreenRow; from: number; text: string } | null = null;

  constructor(private readonly range: TextRange) {}

  /** `row` is null for a line that is gone. */
  add(line: number, row: ScreenRow | null): void {
    const { before, lines } = this;
    const { start, end, isBlock } = this.range;
    this.before = null;
    if (!row) return;
    const from = isBlock || line === start.line ? start.column : 0;
    const to = isBlock || line === end.line ? end.column : undefined;
    const { text } = rowText(row, from, to);
    const goesOn = !isBlock && row.isWrapped && lines.length > 0;
    if (goesOn && before) {
      const length = paddedLength(before.row, before.from);
      lines[lines.length - 1] += " ".repeat(Math.max(0, length - before.text.length));
    }
    if (goesOn) lines[lines.length - 1] += text;
    else lines.push(text);
    if (!isBlock) this.before = { row, from, text };
  }

  take(): string {
    return this.lines.map((line) => line.replaceAll("\u00a0", " ")).join("\n");
  }
}

/** The text of a range whose rows are all at hand; see {@link RangeText}. */
export function rangeText(range: TextRange, rowAt: (line: number) => ScreenRow | null): string {
  const text = new RangeText(range);
  for (let line = range.start.line; line <= range.end.line; line++) text.add(line, rowAt(line));
  return text.take();
}

/** How many characters a full row has from `from` on, empty cells included. */
function paddedLength(row: ScreenRow, from: number): number {
  let length = 0;
  const cols = row.cells.length / CELL_WORDS;
  for (let column = from; column < cols; column++) {
    const content = row.cells[column * CELL_WORDS]!;
    if (widthOf(content) === 0) continue;
    length += Math.max(1, cellText(row, column).length);
  }
  return length;
}

export const SearchQuerySchema = z.object({ text: z.string(), isCaseSensitive: z.boolean() });
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

/** Matches from the first line to the last, no more than `MAX_MATCHES`. */
export const SearchResultSchema = z.object({
  generation: z.number().int(),
  matches: z.array(z.object({ start: CellPositionSchema, end: CellPositionSchema })),
});
export type SearchResult = z.infer<typeof SearchResultSchema>;
export type SearchMatch = SearchResult["matches"][number];
export const MAX_MATCHES = 10_000;

/** A line that may span several rows, as one text. */
export interface LogicalLine {
  /** The number of its first row. */
  line: number;
  text: string;
  /** The row and column of each unit of `text`. */
  cells: CellPosition[];
}

/** Add the matches of `query` in a line to `matches`. */
export function findInLine(
  { text, cells }: LogicalLine,
  query: SearchQuery,
  matches: SearchMatch[],
): void {
  // Case folding can change a text's length, which would put later matches in the wrong cells.
  const lower = text.toLowerCase();
  const isFolded = !query.isCaseSensitive && lower.length === text.length;
  const haystack = isFolded ? lower : text;
  const needle = isFolded ? query.text.toLowerCase() : query.text;
  if (needle === "") return;
  for (
    let at = haystack.indexOf(needle);
    at !== -1 && matches.length < MAX_MATCHES;
    at = haystack.indexOf(needle, at + needle.length)
  ) {
    const last = cells[at + needle.length - 1]!;
    matches.push({ start: cells[at]!, end: { line: last.line, column: last.column + 1 } });
  }
}
