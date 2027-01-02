import { describe, expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ScreenSource } from "@/terminal-host/screen-source";

import {
  addressTo,
  decodeFrame,
  decodeHistoryPage,
  encodeFrame,
  encodeHistoryPage,
  isSameScreen,
  ScreenMismatchError,
  subscriptionOf,
} from "./screen-frame";
import type { ScreenState } from "./screen-model";
import { blankRow, cellText } from "./screen-row";

const encode = (text: string) => new TextEncoder().encode(text);

function screen(cols = 40, rows = 6) {
  const terminal = new Terminal({ cols, rows, scrollback: 100, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  return {
    terminal,
    source,
    print: (text: string) => {
      source.parse(encode(text));
      return source.capture();
    },
  };
}

/** Sends `next` over the wire and checks that it arrives the same. */
function send(base: ScreenState | null, next: ScreenState, held: ScreenState | null = base) {
  const message = encodeFrame(base, next, { withChecksum: true });
  const { state } = decodeFrame(message, held);
  expect(isSameScreen(state, next)).toBe(true);
  return { state, bytes: message.byteLength };
}

describe("screen frames", () => {
  test.each([
    ["text and colors", "plain \x1b[31mred \x1b[38;5;200mpalette \x1b[38;2;1;2;3;48;2;9;8;7mrgb"],
    [
      "attributes",
      "\x1b[1mb\x1b[2md\x1b[3mi\x1b[4mu\x1b[5mk\x1b[7mv\x1b[8mh\x1b[9ms\x1b[53mo\x1b[0m.",
    ],
    ["underline styles and colors", "\x1b[4:3;58;2;10;20;30mcurly\x1b[4:5mdashed\x1b[58;5;9mx"],
    ["wide, combined and emoji", "漢字 e\u0301a\u0308 👩‍💻 🚀 ❤️ ภาษา"],
    [
      "hyperlinks",
      "\x1b]8;;https://a.test\x07one\x1b]8;;\x07 \x1b]8;id=x;https://b.test\x07two\x1b]8;;\x07",
    ],
    ["runs", `${"─".repeat(40)}\x1b[44m \x1b[K\r\n${"=".repeat(20)}\x1b[5Cz`],
    ["a wide character at the edge", `${"x".repeat(39)}漢`],
    ["a wide character cut in half", "漢字漢\x1b[2Gx\x1b[5Gy"],
    ["control pictures and C1", "\u0080\u0085\u00a0\u00ad\u200b\u2028|"],
    ["erased with a background", "\x1b[42m\x1b[2J\x1b[3;3H\x1b[45m\x1b[K"],
    ["modes", "\x1b[?1h\x1b=\x1b[?2004h\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[4 q\x1b[?25l\x1b[4h"],
    ["title and colors", "\x1b]0;hello — ✳\x07\x1b]4;1;#ff00ff\x07\x1b]11;#101010\x07"],
    ["the alternate screen", "shell\x1b[?1049hfull screen"],
  ])("%s arrive whole and as a change", (_name, output) => {
    const { print } = screen();
    const before = print("before\r\n$ ");
    const after = print(output);
    send(null, after);
    send(before, after, send(null, before).state);
  });

  test("a scroll sends the new line only", () => {
    const { print } = screen(120, 40);
    const last = print(
      Array.from({ length: 60 }, (_, i) => `line ${i} ${"word ".repeat(12)}`).join("\r\n"),
    );
    const held = send(null, last).state;
    const next = print("\r\nnew line");
    const { state, bytes } = send(last, next, held);
    expect(bytes).toBeLessThan(40);
    expect(cellText(state.rows.at(-1)!, 0)).toBe("n");
  });

  test("a scrolled region and a shifted repaint move their rows", () => {
    const { print } = screen(120, 40);
    const line = (i: number) => `\x1b[${(i % 40) + 1};1H\x1b[2K${i} ${"text ".repeat(15)}`;
    const before = print(Array.from({ length: 40 }, (_, i) => line(i)).join(""));
    const held = send(null, before).state;
    const scrolled = print("\x1b[5;30r\x1b[30;1H\n\x1b[r");
    const first = send(before, scrolled, held);
    expect(first.bytes).toBeLessThan(40);
    const repaint = Array.from(
      { length: 38 },
      (_, i) => `\x1b[${i + 1};1H\x1b[2K${i + 2} ${"text ".repeat(15)}`,
    );
    const reset = print(Array.from({ length: 40 }, (_, i) => line(i)).join(""));
    const base = send(scrolled, reset, first.state);
    expect(send(reset, print(repaint.join("")), base.state).bytes).toBeLessThan(60);
  });

  test("one changed cell costs a few bytes", () => {
    const { print } = screen(120, 40);
    const before = print(`\x1b[10;1H✳ Working… ${"x".repeat(80)}`);
    const held = send(null, before).state;
    expect(send(before, print("\x1b[10;1H✶\x1b[20;1H"), held).bytes).toBeLessThan(24);
  });

  test("nothing new is the same capture", () => {
    const { print, source } = screen();
    const first = print("hello");
    expect(source.capture()).toBe(first);
    expect(print("\x1b[31m\x1b[0m")).toBe(first);
  });

  test("lines keep their numbers as they scroll away and are renumbered by a resize", () => {
    const { print, terminal, source } = screen(20, 4);
    const before = print(Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\r\n"));
    expect(before.top).toBe(196);
    expect(before.historyStart).toBe(96);
    expect(source.readLogicalLine(150)?.logical.text).toBe("line 150");
    const { first, rows } = source.readLines(90, 10);
    expect(first).toBe(96);
    expect(rows).toHaveLength(4);
    terminal.resize(10, 4);
    source.renumber();
    expect(source.capture().generation).toBe(before.generation + 1);
  });

  test("a frame for a screen the renderer does not have is refused", () => {
    const { print } = screen();
    const [first, second, third] = [print("1"), print("2"), print("3")];
    const frame = encodeFrame(second, third);
    expect(() => decodeFrame(frame, first)).toThrow(ScreenMismatchError);
    expect(() => decodeFrame(frame, null)).toThrow(ScreenMismatchError);
  });

  test("a frame is addressed to a subscription without encoding it again", () => {
    const { print } = screen();
    const frame = encodeFrame(null, print("x"));
    addressTo(frame, 4_000_000_000);
    expect(subscriptionOf(frame)).toBe(4_000_000_000);
    decodeFrame(frame, null);
  });

  test("a page of more than a terminal can have is refused before memory is taken for it", () => {
    const page = { request: 1, generation: 1, historyStart: 0, first: 0, rows: [] };
    expect(decodeHistoryPage(encodeHistoryPage(page, 80))).toEqual(page);
    expect(() => decodeHistoryPage(encodeHistoryPage(page, 2 ** 30))).toThrow("columns");
    const rows = Array.from({ length: 2001 }, () => blankRow(2));
    expect(() => decodeHistoryPage(encodeHistoryPage({ ...page, rows }, 2))).toThrow("2001 lines");
  });
});
