import { describe, expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { rangeText, rowText } from "@/terminal-screen/screen-text";

import { ScreenSource } from "./screen-source";

const encode = (text: string) => new TextEncoder().encode(text);

function sourceOf(cols: number, rows: number, scrollback = 100) {
  const terminal = new Terminal({ cols, rows, scrollback, allowProposedApi: true });
  return { terminal, source: new ScreenSource(terminal, () => {}) };
}
const textOf = (source: ScreenSource) => source.capture().rows.map((row) => rowText(row).text);

describe("erasing above a cursor at the end of the last line", () => {
  // xterm.js looks for the line after it and throws, which loses output and stops its queue.
  for (const erase of ["\x1b[1J", "\x1b[?1J"]) {
    test(`${JSON.stringify(erase)} erases, and the emulator goes on`, async () => {
      const { terminal, source } = sourceOf(5, 3);
      source.parse(encode(`\x1b[?1049h11111222223333\x1b[999;999H${erase}\x1b[2;1Hok`));
      expect(textOf(source)).toEqual(["", "ok", ""]);
      // The queue that nobody forces works as well.
      await new Promise<void>((resolve) => {
        terminal.write(`\x1b[999;999H${erase}\x1b[Hqueued`.slice(0, -1), resolve);
      });
      expect(textOf(source)[0]).toBe("queue");
    });
  }
});

test("a write that waits is called back though the emulator threw on an earlier chunk", async () => {
  const { terminal, source } = sourceOf(10, 2);
  terminal.parser.registerCsiHandler({ final: "z" }, () => {
    throw new Error("a fault of the emulator's");
  });
  const first = Promise.withResolvers<void>();
  terminal.write("\x1b[z", () => first.resolve());
  expect(() => source.parse(encode("after"))).toThrow();
  await first.promise;
  await new Promise<void>((resolve) => {
    terminal.write("", resolve);
  });
  source.parse(encode("!"));
  expect(textOf(source)[0]).toBe("after!");
});

describe("a long history", () => {
  /** Lines that each wrap onto a second row, on a clock that says every look is late. */
  const wrapped = () => {
    const made = sourceOf(10, 2, 2000);
    made.source.parse(encode(`x\r\n${"0123456789abcde\r\n".repeat(900)}`));
    let pauses = 0;
    const now = performance.now.bind(performance);
    let time = 0;
    performance.now = () => (time += 5);
    return {
      ...made,
      pause: () => Promise.resolve(void pauses++),
      pauses: () => pauses,
      restore: () => void (performance.now = now),
    };
  };

  test("is searched in slices, whichever rows its lines start on", async () => {
    const { source, pause, pauses, restore } = wrapped();
    const { matches } = await source
      .search({ text: "9ab", isCaseSensitive: true }, pause)
      .finally(restore);
    expect(matches).toHaveLength(900);
    expect(pauses()).toBeGreaterThan(20);
  });

  test("is copied in slices, and a range past its end is cut there", async () => {
    const { source, pause, pauses, restore } = wrapped();
    const range = {
      start: { line: 1, column: 3 },
      end: { line: Number.MAX_SAFE_INTEGER, column: 1 },
      isBlock: false,
    };
    const text = await source.readText(range, pause).finally(restore);
    expect(text.split("\n").slice(0, 2)).toEqual(["3456789abcde", "0123456789abcde"]);
    expect(pauses()).toBeGreaterThan(20);
    const { first, end } = source.lines;
    const whole = { ...range, end: { line: end - 1, column: 10 } };
    expect(text).toBe(rangeText(whole, (line) => (line < first ? null : source.readLine(line))));
  });
});
