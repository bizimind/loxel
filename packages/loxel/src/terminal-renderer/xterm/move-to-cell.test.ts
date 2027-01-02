import { describe, expect, test } from "bun:test";

import { type CursorGrid, keysToCell } from "./move-to-cell";

const COLS = 10;
function grid(isAlternate: boolean, wrapped: number[] = []): CursorGrid {
  return {
    cols: COLS,
    rows: 6,
    isAlternate,
    isApplicationCursor: false,
    isWrapped: (row) => wrapped.includes(row),
    charactersIn: (_, from, to) => to - from,
  };
}
/** The arrows of `keys` by their letters: A up, B down, C right, D left. */
const arrows = (keys: string) => keys.replaceAll("\x1b[", "");
const at = (row: number, column: number) => ({ row, column });

describe("keysToCell", () => {
  test("only moves sideways in the line a shell edits, which may wrap", () => {
    expect(arrows(keysToCell(at(0, 8), at(0, 5), grid(false)))).toBe("DDD");
    expect(arrows(keysToCell(at(0, 8), at(1, 1), grid(false)))).toBe("CCC");
    expect(arrows(keysToCell(at(2, 1), at(1, 8), grid(false)))).toBe("DDD");
  });

  test("moves between the lines of a full-screen program, then to the column", () => {
    expect(arrows(keysToCell(at(1, 2), at(3, 5), grid(true)))).toBe("BBCCC");
    expect(arrows(keysToCell(at(3, 5), at(1, 2), grid(true)))).toBe("AADDD");
    expect(arrows(keysToCell(at(4, 9), at(5, 3), grid(true)))).toBe("BDDDDDD");
  });

  test("counts a line with the rows it wraps onto as one", () => {
    // Back to the first row of its line, up one line, and over the row that one wraps onto.
    expect(arrows(keysToCell(at(3, 2), at(1, 1), grid(true, [1, 3])))).toBe(
      `${"D".repeat(10)}A${"C".repeat(9)}`,
    );
    expect(arrows(keysToCell(at(1, 2), at(0, 9), grid(true, [1])))).toBe("DDD");
  });

  test("uses the keys of application mode, and none for the cell the cursor is in", () => {
    const application = { ...grid(true), isApplicationCursor: true };
    expect(keysToCell(at(0, 0), at(1, 0), application)).toBe("\x1bOB");
    expect(keysToCell(at(2, 2), at(2, 2), grid(true))).toBe("");
  });
});
