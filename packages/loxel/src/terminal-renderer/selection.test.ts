import { describe, expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ScreenSource } from "@/terminal-host/screen-source";
import { rangeText } from "@/terminal-screen/screen-text";

import { type RowAt, Selection } from "./selection";

/** The lines of a 20-column terminal that printed `output`. */
function lines(output: string): RowAt {
  const terminal = new Terminal({ cols: 20, rows: 8, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  source.parse(new TextEncoder().encode(output));
  return (line) => source.readLine(line);
}

const at = (line: number, column: number) => ({ line, column });

function selected(selection: Selection, rowAt: RowAt): string | null {
  const { range } = selection;
  return range && rangeText(range, rowAt);
}

describe("Selection", () => {
  const rowAt = lines("first (second) third\r\n漢字 plain\r\n");

  test("a click selects nothing, and a drag either way the cells between", () => {
    const selection = new Selection();
    selection.start(at(0, 3), 1, false, rowAt);
    expect(selection.range).toBeNull();
    selection.extend(at(0, 5), rowAt);
    expect(selected(selection, rowAt)).toBe("st");
    selection.extend(at(0, 0), rowAt);
    expect(selected(selection, rowAt)).toBe("fir");
  });

  test("across lines, each ends without its empty cells", () => {
    const selection = new Selection();
    selection.start(at(0, 15), 1, false, rowAt);
    selection.extend(at(1, 4), rowAt);
    expect(selected(selection, rowAt)).toBe("third\n漢字");
    expect(selection.columnsIn(0, 20)).toEqual([15, 20]);
    expect(selection.columnsIn(1, 20)).toEqual([0, 4]);
    expect(selection.columnsIn(2, 20)).toBeNull();
  });

  test("a double click takes the word, and a drag from it whole words", () => {
    const selection = new Selection();
    selection.start(at(0, 9), 2, false, rowAt);
    expect(selected(selection, rowAt)).toBe("second");
    selection.extend(at(0, 16), rowAt);
    expect(selected(selection, rowAt)).toBe("second) third");
    // A bracket goes with its word.
    selection.start(at(0, 6), 2, false, rowAt);
    expect(selected(selection, rowAt)).toBe("(second");
    selection.start(at(1, 1), 2, false, rowAt);
    expect(selected(selection, rowAt)).toBe("漢字");
  });

  test("a double click past the text selects nothing", () => {
    const selection = new Selection();
    selection.start(at(1, 15), 2, false, rowAt);
    expect(selection.range).toBeNull();
  });

  test("words and lines go on over a wrap, which copies as one line", () => {
    const wrapped = lines("say abcdefghijklmnopqrstuvwxyz end\r\n$ ");
    const selection = new Selection();
    selection.start(at(0, 10), 2, false, wrapped);
    expect(selected(selection, wrapped)).toBe("abcdefghijklmnopqrstuvwxyz");
    selection.start(at(1, 2), 3, false, wrapped);
    expect(selected(selection, wrapped)).toBe("say abcdefghijklmnopqrstuvwxyz end");
  });

  test("a block takes the same columns of each line", () => {
    const block = lines("abcd\r\nefgh\r\nij\r\n");
    const selection = new Selection();
    selection.start(at(0, 3), 1, true, block);
    selection.extend(at(2, 1), block);
    expect(selected(selection, block)).toBe("bc\nfg\nj");
  });

  test("everything, and what is left once its lines are gone", () => {
    const selection = new Selection();
    selection.selectRange(at(0, 0), at(1, 20));
    expect(selected(selection, rowAt)).toBe("first (second) third\n漢字 plain");
    selection.trim(1);
    expect(selection.range).not.toBeNull();
    selection.trim(2);
    expect(selection.range).toBeNull();
  });

  test("no-break spaces are copied as spaces", () => {
    const text = lines("a\u00a0b");
    const selection = new Selection();
    selection.start(at(0, 0), 3, false, text);
    expect(selected(selection, text)).toBe("a b");
  });
});
