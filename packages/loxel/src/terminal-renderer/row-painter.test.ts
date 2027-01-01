import { expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ScreenSource } from "@/terminal-host/screen-source";

import { ColorResolver } from "./cell-colors";
import { type GlyphAtlas, LETTERS_END } from "./glyph-atlas";
import { PAINTED_WORDS, paintRow } from "./row-painter";

const COLS = 60;

/** An atlas whose glyphs say what they are of, and that knows some letters beforehand. */
function fakeAtlas(): GlyphAtlas {
  const numbers = new Map<string, number>();
  const numberOf = (...of: unknown[]) => {
    const name = JSON.stringify(of);
    if (!numbers.has(name)) numbers.set(name, numbers.size + 1);
    return numbers.get(name)!;
  };
  const glyph = (code: number, style: number, color: number) =>
    code === 0x20 && style < 4 ? 0 : numberOf(code, style, color);
  return {
    glyph,
    textGlyph: numberOf,
    underlineGlyph: numberOf,
    letters: (style: number, color: number) =>
      Int32Array.from({ length: LETTERS_END }, (_, code) =>
        code % 3 === 0 ? -1 : glyph(code, style, color),
      ),
    metrics: { cellWidth: 8, cellHeight: 16, charHeight: 15, charTop: 0 },
    font: { size: 13 },
    devicePixelRatio: 1,
  } as unknown as GlyphAtlas;
}

test("letters painted together look as they do one by one", () => {
  const terminal = new Terminal({ cols: COLS, rows: 8, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  source.parse(
    new TextEncoder().encode(
      [
        "plain words, then \x1b[1;31mbold red\x1b[0m and \x1b[2mdim\x1b[0m \x1b[7minverse  text\x1b[0m",
        "\x1b[44mon blue   with spaces\x1b[0m\x1b[41m then red\x1b[0m",
        "\x1b[4munderlined words\x1b[0m \x1b[9mstruck\x1b[0m \x1b[8mhidden\x1b[0m end",
        "漢字 wide, é combining, ─┐ shapes ─ and ▒ more",
        "a full row of letters that goes on to the very last column.x",
        "\x1b[3mitalics\x1b[0m",
      ].join("\r\n"),
    ),
  );
  const theme = {
    foreground: 0xd4d4d4,
    background: 0x141414,
    cursor: 0xffffff,
    selection: 0x335577,
    ansi: Array.from({ length: 16 }, (_, index) => index * 0x0f0f0f),
    minimumContrast: 4.5,
  };
  const atlas = fakeAtlas();
  const colors = new ColorResolver(theme, new Map());
  const inOrder = {
    visualToLogical: Array.from({ length: COLS }, (_, x) => x),
    mirrored: new Map(),
  };
  const { rows } = source.capture();
  const paint = (order?: typeof inOrder) => {
    const cells = new Uint32Array(rows.length * COLS * PAINTED_WORDS).fill(0xdead);
    const underlines: number[][] = [];
    for (const [y, row] of rows.entries()) {
      paintRow({ cells, underlines }, row, y, COLS, atlas, colors, undefined, order);
    }
    // The colors of a cell that draws nothing do not matter.
    for (let at = 0; at < cells.length; at += PAINTED_WORDS) if (cells[at] === 0) cells[at + 1] = 0;
    return { cells, underlines };
  };
  // Given an order, each cell is painted for itself.
  expect(paint()).toEqual(paint(inOrder));
});
