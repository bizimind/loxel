/**
 * Lines of full blocks that can be read back from a picture: what line it is, and whether every
 * block has the size and the place of a cell. No letter shape or anti-aliasing is in the way.
 */

/** Cells of a line before its body: a mark no other part has, and the line's number. */
const ID_BITS = 8;
export const LINE_MARK = "1110";
export const LINE_HEAD = LINE_MARK.length + ID_BITS * 2 + 1;

/** The cells of line `number`, `length` of them: 1 for a block, 0 for none. */
export function patternCells(number: number, length: number): string {
  let cells = LINE_MARK;
  for (let bit = ID_BITS - 1; bit >= 0; bit--) cells += (number >> bit) & 1 ? "10" : "01";
  cells += "0";
  // The body never has the mark in it, and differs between lines that follow each other.
  while (cells.length < length) cells += number % 2 ? "10" : "100";
  return cells.slice(0, length);
}

export const patternLine = (number: number, length: number): string =>
  patternCells(number, length).replaceAll("1", "\u2588").replaceAll("0", " ");

/** What a shell's terminal shows before its cursor: no line of the pattern has as much in a row. */
export const PROMPT_CELLS = "111111";
export const PROMPT = "\u2588".repeat(PROMPT_CELLS.length);

/** How long line `number` of a shell's output is: many are longer than a terminal is wide. */
export const outputLength = (number: number): number => 40 + ((number * 37) % 120);

const withoutEnd = (cells: string) => cells.replace(/0+$/, "");

/**
 * What is wrong with the rows of a shell's terminal `cols` wide; null where nothing is. Whether the
 * cursor is in view is another question ({@link hasPrompt}).
 */
export function problemWithOutput(rows: readonly string[], cols: number): string | null {
  let expected: string[] = [];
  let previous: number | null = null;
  for (const [index, row] of rows.entries()) {
    if (row.startsWith(PROMPT_CELLS)) {
      const isLast = rows.slice(index + 1).every((later) => withoutEnd(later) === "");
      return isLast && expected.length === 0 ? null : `row ${index} has the prompt too early`;
    }
    const number = lineOfCells(row);
    if (number !== null) {
      if (expected.length > 0) return `row ${index} starts a line before the last one ended`;
      if (previous !== null && number !== previous + 1) {
        return `line ${number} follows line ${previous} at row ${index}`;
      }
      previous = number;
      const cells = patternCells(number, outputLength(number));
      for (let at = 0; at < cells.length; at += cols) expected.push(cells.slice(at, at + cols));
    } else if (previous === null) continue;
    const wanted = expected.shift();
    if (wanted === undefined) return `row ${index} is nothing that was printed`;
    // A panel that just got narrower cuts off the ends.
    if (withoutEnd(row) !== withoutEnd(wanted.slice(0, row.length)))
      return `row ${index} is wrapped elsewhere`;
  }
  return null;
}

/** The lines a shell's terminal has before its prompt. */
export const OUTPUT_LINES = 120;

/**
 * How many rows a shell's picture has, `cols` wide, by how many would follow those in view down to
 * the prompt; null where that is in view, and nothing is cut off.
 */
export function rowsOfPicture(rows: readonly string[], cols: number): number | null {
  if (rows.some((row) => row.startsWith(PROMPT_CELLS))) return null;
  const start = rows.findLastIndex((row) => lineOfCells(row) !== null);
  if (start < 0) return null;
  let total = start + 1;
  for (let line = lineOfCells(rows[start]!)!; line < OUTPUT_LINES; line++) {
    total += Math.ceil(outputLength(line) / cols);
  }
  return total;
}

/** The number of the line whose first row has these cells, or null for another row. */
export function lineOfCells(cells: string): number | null {
  if (!cells.startsWith(LINE_MARK) || cells.length < LINE_HEAD) return null;
  let number = 0;
  for (let bit = 0; bit < ID_BITS; bit++) {
    const pair = cells.slice(LINE_MARK.length + bit * 2, LINE_MARK.length + bit * 2 + 2);
    if (pair !== "10" && pair !== "01") return null;
    number = number * 2 + Number(pair === "10");
  }
  return number;
}
