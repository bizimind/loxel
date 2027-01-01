/**
 * Compares what a renderer ends up with, through the host's capture, the wire format and the
 * renderer's grid, with what xterm.js itself shows for the same bytes, read through its public API:
 * at every frame, for the benchmark's recorded sessions and for random streams.
 */
import { describe, expect, test } from "bun:test";

import { type IBufferCell, Terminal } from "@xterm/headless";

import { decodeHistoryPage, encodeFrame, encodeHistoryPage } from "@/terminal-screen/screen-frame";
import type { ScreenState } from "@/terminal-screen/screen-model";
import { ScreenReceiver } from "@/terminal-screen/screen-receiver";
import {
  BG,
  CELL_WORDS,
  cellText,
  COLOR_MASK,
  COLOR_MODE_MASK,
  FG,
  type ScreenRow,
  widthOf,
} from "@/terminal-screen/screen-row";

import { loadRecordings } from "../../scripts/bench-terminal/recording";
import { seededRandom } from "../../scripts/bench-terminal/synthetic";
import { ScreenSource } from "./screen-source";

const OPTIONS = { allowProposedApi: true, scrollback: 500, logLevel: "off" } as const;

/** A cell as the public API has it, in the words a screen row uses. */
function describeXtermCell(cell: IBufferCell): string {
  const flag = (value: number) => (value ? 1 : 0);
  return [
    cell.getChars(),
    cell.getWidth(),
    cell.getFgColorMode(),
    // -1 for the default color.
    Math.max(0, cell.getFgColor()),
    cell.getBgColorMode(),
    Math.max(0, cell.getBgColor()),
    flag(cell.isBold()),
    flag(cell.isItalic()),
    flag(cell.isDim()),
    flag(cell.isUnderline()),
    flag(cell.isBlink()),
    flag(cell.isInverse()),
    flag(cell.isInvisible()),
    flag(cell.isStrikethrough()),
    flag(cell.isOverline()),
  ].join(",");
}

/** A color as the public API has it: a palette color is its number, whatever else its word holds. */
function colorValue(word: number): number {
  const mode = word & COLOR_MODE_MASK;
  if (mode === 0) return 0;
  return word & (mode === COLOR_MODE_MASK ? COLOR_MASK : 0xff);
}

function describeOwnCell(row: ScreenRow, column: number): string {
  const word = column * CELL_WORDS;
  const [content = 0, foreground = 0, background = 0] = row.cells.subarray(word, word + 3);
  const flag = (value: number) => (value ? 1 : 0);
  const extended = background & BG.extended ? row.extended?.get(column) : undefined;
  const underlineStyle = extended?.link ? 5 : ((extended?.underline ?? 0) >>> 26) & 7;
  return [
    cellText(row, column),
    widthOf(content),
    foreground & COLOR_MODE_MASK,
    colorValue(foreground),
    background & COLOR_MODE_MASK,
    colorValue(background),
    flag(foreground & FG.bold),
    flag(background & BG.italic),
    flag(background & BG.dim),
    flag(extended && underlineStyle !== 0 ? 1 : foreground & FG.underline),
    flag(foreground & FG.blink),
    flag(foreground & FG.inverse),
    flag(foreground & FG.invisible),
    flag(foreground & FG.strikethrough),
    flag(background & BG.overline),
  ].join(",");
}

function compareRow(oracle: Terminal, line: number, row: ScreenRow, where: string): void {
  const expected = oracle.buffer.active.getLine(line)!;
  let cell: IBufferCell | undefined;
  if (expected.isWrapped !== row.isWrapped) throw new Error(`${where}: wrapped differs`);
  for (let column = 0; column < oracle.cols; column++) {
    cell = expected.getCell(column, cell);
    const wanted = describeXtermCell(cell!);
    const got = describeOwnCell(row, column);
    if (wanted !== got) throw new Error(`${where}, column ${column}: ${got} instead of ${wanted}`);
  }
}

const TRACKING = { none: "none", x10: "x10", vt200: "vt200", drag: "drag", any: "any" };

function compareScreen(oracle: Terminal, title: string, screen: ScreenState, where: string): void {
  const { active } = oracle.buffer;
  expect([where, screen.cols, screen.rows.length]).toEqual([where, oracle.cols, oracle.rows]);
  for (const [y, row] of screen.rows.entries()) {
    compareRow(oracle, active.baseY + y, row, `${where}, row ${y}`);
  }
  const { modes } = screen;
  expect({
    where,
    cursor: [screen.cursorX, screen.cursorY],
    title: screen.title,
    isAlternate: modes.isAlternate,
    applicationCursorKeys: modes.applicationCursorKeys,
    applicationKeypad: modes.applicationKeypad,
    bracketedPaste: modes.bracketedPaste,
    insert: modes.insert,
    origin: modes.origin,
    reverseWraparound: modes.reverseWraparound,
    reportsFocus: modes.reportsFocus,
    wraparound: modes.wraparound,
    mouse: TRACKING[modes.mouseTracking],
  }).toEqual({
    where,
    cursor: [active.cursorX, active.cursorY],
    title,
    isAlternate: active.type === "alternate",
    applicationCursorKeys: oracle.modes.applicationCursorKeysMode,
    applicationKeypad: oracle.modes.applicationKeypadMode,
    bracketedPaste: oracle.modes.bracketedPasteMode,
    insert: oracle.modes.insertMode,
    origin: oracle.modes.originMode,
    reverseWraparound: oracle.modes.reverseWraparoundMode,
    reportsFocus: oracle.modes.sendFocusMode,
    wraparound: oracle.modes.wraparoundMode,
    mouse: oracle.modes.mouseTrackingMode,
  });
}

/** One session, streamed to a renderer and run by xterm.js beside it. */
class Comparison {
  private readonly host: Terminal;
  private readonly oracle: Terminal;
  private readonly source: ScreenSource;
  private readonly receiver = new ScreenReceiver();
  private sent: ScreenState | null = null;
  private title = "";

  constructor(cols: number, rows: number) {
    this.host = new Terminal({ cols, rows, ...OPTIONS });
    this.oracle = new Terminal({ cols, rows, ...OPTIONS });
    this.oracle.onTitleChange((title) => {
      this.title = title;
    });
    this.source = new ScreenSource(this.host, () => {});
    // For the one sequence xterm.js throws on, which a source has it do (screen-source.test.ts).
    void new ScreenSource(this.oracle, () => {});
  }

  /** False when xterm.js cannot take the data itself: there is nothing to compare with then. */
  async print(data: Uint8Array): Promise<boolean> {
    try {
      this.source.parse(data.slice());
    } catch {
      return false;
    }
    await new Promise<void>((resolve) => {
      this.oracle.write(data.slice(), resolve);
    });
    return true;
  }

  resize(cols: number, rows: number): void {
    for (const terminal of [this.host, this.oracle]) terminal.resize(cols, rows);
    this.source.renumber();
  }

  compare(where: string): void {
    const screen = this.source.capture();
    if (screen !== this.sent) {
      this.receiver.receive(encodeFrame(this.sent, screen, { withChecksum: true }), (error) => {
        throw error;
      });
      this.sent = screen;
    }
    compareScreen(this.oracle, this.title, this.receiver.screen!, where);
  }

  /** The history, as the renderer pages it in. */
  compareHistory(where: string): void {
    if (this.oracle.buffer.active.type !== "normal") return;
    const { first, end, generation } = this.source.lines;
    for (let line = first; line < end; line += 100) {
      const page = this.source.readLines(line, 100);
      const message = encodeHistoryPage(
        { request: 1, generation, historyStart: first, ...page },
        this.host.cols,
      );
      for (const [index, row] of decodeHistoryPage(message).rows.entries()) {
        compareRow(this.oracle, line - first + index, row, `${where}, line ${line + index}`);
      }
    }
  }

  dispose(): void {
    this.source.dispose();
    this.host.dispose();
    this.oracle.dispose();
  }
}

describe("recorded sessions arrive as xterm.js shows them", () => {
  for (const recording of loadRecordings()) {
    test(
      recording.title,
      async () => {
        const comparison = new Comparison(recording.cols, recording.rows);
        let printed = 0;
        for (const [index, chunk] of recording.chunks.entries()) {
          await comparison.print(chunk.data);
          // At a frame's pace: every few chunks of a busy stretch, and after each pause.
          const gap = (recording.chunks[index + 1]?.at ?? Infinity) - chunk.at;
          if (++printed % 5 === 0 || gap > 16) comparison.compare(`chunk ${index}`);
        }
        comparison.compareHistory("the history");
        comparison.dispose();
      },
      60_000,
    );
  }
});

const TEXTS = [
  "a",
  "word",
  "  ",
  "漢字",
  "é",
  "e\u0301",
  "👩‍💻",
  "🇯🇵",
  "❤️",
  "─│┌",
  "שלום",
  "ภาษา",
  "\u00a0",
  "\u200b",
];
const CONTROLS = ["\r", "\n", "\r\n", "\b", "\t", "\x0b", "\x0e", "\x0f", "\x07"];
const ESCAPES = ["7", "8", "D", "E", "M", "H", "c", "=", ">", "(0", "(B", "#8", "N", "O", "\\"];
const FINALS = "@ABCDEFGHIJKLMPSTXZ`abcdefghlmnqrstu";
const PRIVATE_MODES = [
  1, 3, 5, 6, 7, 9, 12, 25, 45, 47, 66, 1000, 1002, 1003, 1004, 1005, 1006, 1016, 1047, 1048, 1049,
  2004, 2026,
];
const OSCS = [
  "0;title",
  "2;another title",
  "4;1;#123456",
  "10;#ffffff",
  "104",
  "8;;https://a.test/x",
  "8;id=1;https://b.test",
  "8;;",
  "52;c;?",
  "1337;nothing",
];

/** A stream of text and every kind of sequence, valid or not, cut anywhere. */
function randomStream(random: () => number, pieces: number): Uint8Array {
  const pick = <T>(from: ArrayLike<T>): T => from[Math.floor(random() * from.length)]!;
  const number = () => String(Math.floor(random() ** 3 * 120));
  let output = "";
  for (let piece = 0; piece < pieces; piece++) {
    const kind = random();
    if (kind < 0.35) output += pick(TEXTS);
    else if (kind < 0.45) output += pick(CONTROLS);
    else if (kind < 0.5) output += `\x1b${pick(ESCAPES)}`;
    else if (kind < 0.7) {
      const count = Math.floor(random() * 4);
      output += `\x1b[${Array.from({ length: count }, number).join(";")}${pick(FINALS)}`;
    } else if (kind < 0.85) {
      const styles = [
        "0",
        "1",
        "2",
        "3",
        "4",
        "5",
        "7",
        "8",
        "9",
        "21",
        "22",
        "24",
        "53",
        "55",
        "4:2",
        "4:3",
        "4:4",
        "4:5",
        "39",
        "49",
        "59",
      ];
      const colors = [
        `3${Math.floor(random() * 8)}`,
        `10${Math.floor(random() * 8)}`,
        `38;5;${number()}`,
        `48;5;${number()}`,
        `38;2;${number()};${number()};${number()}`,
        `48;2;${number()};${number()};${number()}`,
        `58;5;${number()}`,
        `58:2::${number()}:${number()}:${number()}`,
      ];
      output += `\x1b[${random() < 0.5 ? pick(styles) : pick(colors)}m`;
    } else if (kind < 0.92) output += `\x1b[?${pick(PRIVATE_MODES)}${random() < 0.5 ? "h" : "l"}`;
    else if (kind < 0.95) output += `\x1b]${pick(OSCS)}${random() < 0.5 ? "\x07" : "\x1b\\"}`;
    else if (kind < 0.97) output += `\x1b[${Math.floor(random() * 7)} q`;
    else if (kind < 0.99) output += `\x1b[${Math.floor(random() * 3)}"q`;
    else output += String.fromCharCode(Math.floor(random() * 256));
  }
  const bytes = new TextEncoder().encode(output);
  // Bytes that are no text, too.
  if (random() < 0.3 && bytes.length > 0) bytes[Math.floor(random() * bytes.length)] = 0xff;
  return bytes;
}

const STEPS = 25;

describe("random streams arrive as xterm.js shows them", () => {
  // `SCREEN_FUZZ=5000` runs the long version, and `SCREEN_FUZZ_FROM` starts at another seed.
  const seeds = Number(process.env.SCREEN_FUZZ ?? 60);
  const first = Number(process.env.SCREEN_FUZZ_FROM ?? 1);
  test(`${seeds} streams`, async () => {
    for (let seed = first; seed < first + seeds; seed++) {
      const random = seededRandom(seed);
      const size = () => [2 + Math.floor(random() * 60), 1 + Math.floor(random() * 20)] as const;
      const comparison = new Comparison(...size());
      let step = 0;
      for (; step < STEPS; step++) {
        const bytes = randomStream(random, 1 + Math.floor(random() * 30));
        const cut = Math.floor(random() * bytes.length);
        if (!(await comparison.print(bytes.subarray(0, cut)))) break;
        if (random() < 0.3) comparison.compare(`seed ${seed}, half of step ${step}`);
        if (!(await comparison.print(bytes.subarray(cut)))) break;
        if (random() < 0.08) comparison.resize(...size());
        comparison.compare(`seed ${seed}, step ${step}`);
      }
      if (step === STEPS) comparison.compareHistory(`seed ${seed}, the history`);
      comparison.dispose();
    }
  }, 600_000);
});
