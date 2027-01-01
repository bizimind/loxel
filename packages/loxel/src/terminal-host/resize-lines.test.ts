/** The renderer's own resize against the emulator's: the two must lay out the same lines. */
import { describe, expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { CELL_WORDS, cellText, type ScreenRow } from "@/terminal-screen/screen-row";
import { resizeLines, type TerminalLines } from "@/terminal-screen/xterm/resize-lines";

import { ScreenSource } from "./screen-source";

/** More with `RESIZE_SEEDS`, after a change to either side. */
const SEEDS = Number(process.env.RESIZE_SEEDS ?? 400);

/** Numbers that only depend on the seed. */
function randomFrom(seed: number): (below: number) => number {
  let state = seed * 2654435761 + 1;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) >>> 0;
    state = Math.imul(state ^ (state >>> 12), 0x297a2d39) >>> 0;
    return ((state ^ (state >>> 15)) >>> 0) % below;
  };
}

function textOf(row: ScreenRow, cols: number): string {
  let text = "";
  for (let column = 0; column < cols; column++) {
    text += column < row.cells.length / CELL_WORDS ? cellText(row, column) || " " : " ";
  }
  return (row.isWrapped ? "+" : " ") + text.trimEnd();
}

function linesOf(terminal: Terminal, source: ScreenSource): TerminalLines {
  const { cols, rows, buffer } = terminal;
  const { first, end } = source.lines;
  return {
    cols,
    rows,
    lines: source.readLines(first, end - first).rows,
    top: buffer.active.baseY,
    cursorX: buffer.active.cursorX,
    cursorY: buffer.active.cursorY,
  };
}

const describeLines = ({ cols, lines, top, rows, cursorX, cursorY }: TerminalLines) => ({
  top,
  cursor: [cursorX, cursorY],
  history: lines.slice(0, top).map((row) => textOf(row, cols)),
  screen: lines.slice(top, top + rows).map((row) => textOf(row, cols)),
});

function terminalWith(text: string, cols: number, rows: number) {
  const terminal = new Terminal({ cols, rows, scrollback: 1000, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  source.parse(new TextEncoder().encode(text));
  return { terminal, source };
}

function randomOutput(random: (below: number) => number, cols: number, rows: number): string {
  let text = "";
  for (let left = random(3 * rows) + 1; left > 0; left--) {
    const length = random(4) === 0 ? random(cols * 4) : random(cols);
    for (let at = 0; at < length; at++) {
      const kind = random(20);
      if (kind === 0) text += "表";
      else if (kind === 1) text += "e\u0301";
      else if (kind < 6) text += " ";
      else text += String.fromCharCode(97 + random(26));
    }
    if (random(8) === 0) text += `\x1b[4${random(8)}m  \x1b[0m`;
    if (left > 1 || random(2) === 0) text += "\r\n";
  }
  if (random(5) === 0) text += `\x1b[${random(rows) + 1};${random(cols) + 1}H`;
  if (random(8) === 0) text += "typed here";
  return text;
}

describe("resizeLines", () => {
  test(`lays ${SEEDS} random terminals out as the emulator does, resize after resize`, () => {
    for (let seed = 1; seed <= SEEDS; seed++) {
      const random = randomFrom(seed);
      const [cols, rows] = [random(40) + 4, random(12) + 2];
      const { terminal, source } = terminalWith(randomOutput(random, cols, rows), cols, rows);
      let local = linesOf(terminal, source);
      for (let step = 0; step < 4; step++) {
        const size = { cols: random(50) + 3, rows: random(14) + 1 };
        terminal.resize(size.cols, size.rows);
        source.renumber();
        local = resizeLines(local, size, true);
        expect({ seed, step, ...describeLines(local) }).toEqual({
          seed,
          step,
          ...describeLines(linesOf(terminal, source)),
        });
      }
      terminal.dispose();
    }
  });
});
