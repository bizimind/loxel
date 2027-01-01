import { describe, expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ScreenSource } from "@/terminal-host/screen-source";
import { encodeFrame, type HistoryPage } from "@/terminal-screen/screen-frame";
import { DEFAULT_MODES, type ScreenState } from "@/terminal-screen/screen-model";
import { blankRow, NULL_CONTENT, type ScreenRow } from "@/terminal-screen/screen-row";
import { rowText } from "@/terminal-screen/screen-text";

import { seededRandom } from "../../scripts/bench-terminal/synthetic";
import type { TerminalLook } from "./terminal-look";
import { TerminalView } from "./terminal-view";

const COLS = 4;
const HEIGHT = 2;

/** A row that says which line it is. */
function rowOf(line: number): ScreenRow {
  const row = blankRow(COLS);
  row.cells[0] = NULL_CONTENT | (0x1000 + line);
  return row;
}
const lineOf = (row: ScreenRow | null) => row && (row.cells[0]! & 0xffff) - 0x1000;

const screenAt = (top: number, generation = 1, version = top): ScreenState => ({
  version,
  cols: COLS,
  rows: Array.from({ length: HEIGHT }, (_, y) => rowOf(top + y)),
  cursorX: 0,
  cursorY: 0,
  modes: DEFAULT_MODES,
  title: "",
  historyStart: 0,
  top,
  generation,
  colors: new Map(),
});

function createView() {
  const requests: { first: number; count: number }[] = [];
  const view = new TerminalView(1, "t", {} as TerminalLook, {
    requestHistory: (first, count) => requests.push({ first, count }),
    changed: () => {},
  });
  const show = (state: ScreenState) => {
    const before = view.screen;
    view.receiver.screen = state;
    const changed = state.rows.map((_, y) => y);
    view.applyFrame({ state, changed, isWhole: before === null }, before);
  };
  const answer = (request: number, generation = 1): HistoryPage => {
    const { first, count } = requests[request - 1]!;
    const rows = Array.from({ length: count }, (_, index) => rowOf(first + index));
    return { request, generation, historyStart: 0, first, rows };
  };
  return { view, requests, show, answer };
}

describe("TerminalView and its history", () => {
  test("lines of an older numbering are not shown for those of the new one", () => {
    const { view, show, answer } = createView();
    show(screenAt(200));
    view.scrollToLine(150);
    view.receiveHistory(answer(1));
    expect(lineOf(view.rowAt(150))).toBe(150);
    show(screenAt(180, 2, 201));
    expect(view.rowAt(150)).toBeNull();
  });

  test("an answer that comes while it has no screen ends the request", () => {
    const { view, requests, show, answer } = createView();
    show(screenAt(200));
    view.scrollToLine(150);
    const asked = requests.length;
    view.receiver.screen = null;
    for (let request = 1; request <= asked; request++) view.receiveHistory(answer(request));
    show(screenAt(200));
    expect(lineOf(view.rowAt(150))).toBe(150);
    expect(requests).toHaveLength(asked);
  });
});

/** A terminal of the host's with lines of text, and a view that is sent its screens. */
function streamed(text: string, cols = 20, rows = 6) {
  const terminal = new Terminal({ cols, rows, scrollback: 500, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  const { view, requests } = createView();
  const send = () => {
    const before = view.receiver.screen;
    const frame = encodeFrame(null, source.capture());
    const received = view.receiver.receive(frame, (error) => {
      throw error;
    });
    view.applyFrame(received!, before);
  };
  const print = (output: string) => {
    source.parse(new TextEncoder().encode(output));
    send();
  };
  const resizeHost = (newCols: number, newRows: number) => {
    terminal.resize(newCols, newRows);
    source.renumber();
  };
  const shown = () => view.screenText().map((row) => row.trimEnd());
  /** The lines above the screen that the view has another text for than the host. */
  const wrongLines = () => {
    const { first, end } = source.lines;
    const { top } = view.receiver.screen!;
    return source.readLines(first, end - first).rows.flatMap((row, index) => {
      const known = first + index < top ? view.finalRowAt(first + index) : null;
      return known && rowText(known).text !== rowText(row).text
        ? [`${first + index}: ${rowText(known).text}, not ${rowText(row).text}`]
        : [];
    });
  };
  print(text);
  return { view, requests, send, print, resizeHost, shown, wrongLines };
}

/** Lines as a program prints them, one after another, so that each is seen on the screen. */
const LINES = Array.from(
  { length: 12 },
  (_, line) => `line ${line} ${"word ".repeat(line % 4)}end`,
);

describe("TerminalView at the size of its panel", () => {
  const printed = () => {
    const made = streamed("");
    for (const line of LINES) made.print(`${line}\r\n`);
    made.print("$ ");
    return made;
  };

  test("shows at once what the host will send, and nothing moves when it does", () => {
    const { view, resizeHost, send, shown } = printed();
    for (const [cols, rows] of [
      [9, 6],
      [34, 6],
      [34, 9],
      [15, 3],
    ] as const) {
      view.setSize({ cols, rows });
      const local = shown();
      expect(local).toHaveLength(rows);
      expect(view.state()?.cols).toBe(cols);
      resizeHost(cols, rows);
      send();
      expect(shown()).toEqual(local);
      expect(local.at(-1)).toBe("$");
    }
  });

  test("goes on from the host's screen of a size the panel had before", () => {
    const { view, resizeHost, send, shown } = printed();
    view.setSize({ cols: 12, rows: 6 });
    resizeHost(12, 6);
    view.setSize({ cols: 9, rows: 6 });
    const local = shown();
    send();
    expect(shown()).toEqual(local);
    view.setSize({ cols: 40, rows: 8 });
    resizeHost(40, 8);
    const wide = shown();
    send();
    expect(shown()).toEqual(wide);
  });

  test("what it keeps of the history is the host's after every resize", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const random = seededRandom(seed);
      const below = (limit: number) => Math.floor(random() * limit);
      const { view, print, resizeHost, send, wrongLines } = streamed("", 10 + below(20), 3);
      for (let line = 0; line < 40; line++) {
        const length = below(4) === 0 ? below(90) : below(12);
        print(`${String.fromCodePoint(65 + (line % 26)).repeat(length)}\r\n`);
      }
      for (let step = 0; step < 3; step++) {
        const size = { cols: 5 + below(36), rows: 2 + below(6) };
        view.setSize(size);
        resizeHost(size.cols, size.rows);
        send();
        expect({ seed, step, wrong: wrongLines() }).toEqual({ seed, step, wrong: [] });
      }
    }
  });

  test("leaves a full-screen program's lines as they are, and keeps its cursor in view", () => {
    for (const enter of ["\x1b[?1049h", "\x1b[?25l"]) {
      const { view, print, shown } = streamed("");
      print(`${enter}\x1b[2J\x1b[H${"=".repeat(20)}\r\nname\r\n\r\n\r\n\r\n> prompt`);
      view.setSize({ cols: 10, rows: 6 });
      expect(shown()[0]).toStartWith("=".repeat(10));
      expect(shown()[1]).toBe("name");
      view.setSize({ cols: 30, rows: 3 });
      expect(shown()).toEqual(["", "", "> prompt"]);
      view.setSize({ cols: 20, rows: 6 });
      expect(shown()[0]).toBe("=".repeat(20));
    }
  });

  test("has another window's size where that one decides it", () => {
    const { view } = printed();
    view.setSize({ cols: 9, rows: 4 });
    view.setSize(null);
    expect(view.state()).toMatchObject({ cols: 20, rows: 6 });
  });

  test("asks for the lines it never saw, and for none it did", () => {
    const seen = printed();
    seen.view.fillHistory();
    expect(seen.requests).toEqual([]);
    const flooded = streamed(LINES.join("\r\n"));
    flooded.view.fillHistory();
    expect(flooded.requests).toHaveLength(1);
  });

  test("lines that are not here yet are blank, not the first there are", () => {
    const { view, shown } = streamed(LINES.join("\r\n"));
    const before = shown().filter((row) => row !== "");
    view.setSize({ cols: 20, rows: 12 });
    expect(shown().slice(0, 3)).toEqual(["", "", ""]);
    expect(shown().slice(-before.length)).toEqual(before);
  });
});
