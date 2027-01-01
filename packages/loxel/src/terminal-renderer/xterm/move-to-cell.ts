/**
 * The arrow keys that bring a program's cursor to a cell the user clicked with Option or Alt held,
 * as xterm.js 6.0.0 sends them (src/browser/input/MoveToCell.ts).
 *
 * Copyright (c) 2018 The xterm.js authors. All rights reserved. MIT, see LICENSE.
 */

interface Cell {
  column: number;
  row: number;
}

/** The screen the cursor moves on. */
export interface CursorGrid {
  cols: number;
  rows: number;
  /** A full-screen program moves between lines; a shell only has the one it edits. */
  isAlternate: boolean;
  isApplicationCursor: boolean;
  isWrapped: (row: number) => boolean;
  /** How many characters are between two columns of a row, the end excluded. */
  charactersIn: (row: number, from: number, to: number) => number;
}

export function keysToCell(from: Cell, to: Cell, grid: CursorGrid): string {
  const key = (direction: "A" | "B" | "C" | "D") =>
    (grid.isApplicationCursor ? "\x1bO" : "\x1b[") + direction;
  if (!grid.isAlternate) {
    // A line that wraps is one line to the shell.
    const distance = (to.row - from.row) * grid.cols + to.column - from.column;
    return key(distance < 0 ? "D" : "C").repeat(Math.abs(distance));
  }
  const firstRow = (row: number) => {
    let first = row;
    while (first > 0 && grid.isWrapped(first)) first--;
    return first;
  };
  const [start, end] = [firstRow(from.row), firstRow(to.row)];
  let lines = 0;
  for (let row = Math.min(start, end); row < Math.max(start, end); row++) {
    if (!grid.isWrapped(row)) lines++;
  }
  if (lines === 0) {
    const isForward = from.row < to.row || (from.row === to.row && from.column < to.column);
    const [first, last] = isForward ? [from, to] : [to, from];
    return key(isForward ? "C" : "D").repeat(between(first, last, grid));
  }
  // To the start of its line first, so that up and down count whole lines.
  const back = key("D").repeat(between({ column: from.column, row: start }, from, grid));
  const vertical = key(start > end ? "A" : "B").repeat(lines);
  const isRight = from.column < to.column || end < to.row;
  const [left, right] = isRight
    ? [{ column: from.column, row: end }, to]
    : [to, { column: from.column, row: end }];
  return back + vertical + key(isRight ? "C" : "D").repeat(between(left, right, grid));
}

/** Characters from one cell to a later one. */
function between(first: Cell, last: Cell, { cols, charactersIn }: CursorGrid): number {
  if (first.row === last.row) return charactersIn(first.row, first.column, last.column);
  let count = charactersIn(first.row, first.column, cols);
  for (let row = first.row + 1; row < last.row; row++) count += charactersIn(row, 0, cols);
  return count + charactersIn(last.row, 0, last.column);
}
