import { describe, expect, test } from "bun:test";

import type { HistoryPage } from "@/terminal-screen/screen-frame";
import { DEFAULT_MODES, type ScreenState } from "@/terminal-screen/screen-model";
import { blankRow, NULL_CONTENT, type ScreenRow } from "@/terminal-screen/screen-row";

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
