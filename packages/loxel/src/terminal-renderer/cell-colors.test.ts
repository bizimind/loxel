import { describe, expect, test } from "bun:test";

import { SPECIAL_COLORS } from "@/terminal-screen/screen-model";
import { BG, COLOR_MODE, FG } from "@/terminal-screen/screen-row";

import { ColorResolver, MATCH_BACKGROUND } from "./cell-colors";
import type { TerminalTheme } from "./terminal-look";

const theme: TerminalTheme = {
  foreground: 0xd0d0d0,
  background: 0x101010,
  cursor: 0xffffff,
  selection: 0x304060,
  ansi: Array.from({ length: 16 }, (_, index) => index * 0x101010),
  minimumContrast: 1,
};
const resolver = (changes: Partial<TerminalTheme> = {}, overrides = new Map<number, number>()) =>
  new ColorResolver({ ...theme, ...changes }, overrides);
const red = COLOR_MODE.rgb | 0xff0000;
const LETTER = 0x61;

describe("ColorResolver", () => {
  test("default, palette and true colors", () => {
    const colors = resolver();
    expect(colors.resolve(0, 0, LETTER, "none")).toEqual({
      foreground: 0xd0d0d0,
      background: -1,
      isDim: false,
    });
    expect(colors.resolve(COLOR_MODE.palette16 | 2, red, LETTER, "none")).toMatchObject({
      foreground: 0x202020,
      background: 0xff0000,
    });
    expect(colors.resolve(COLOR_MODE.palette256 | 196, 0, LETTER, "none").foreground).toBe(
      0xff0000,
    );
  });

  test("bold text takes the bright one of the first eight colors", () => {
    const word = (COLOR_MODE.palette16 | 1 | FG.bold) >>> 0;
    expect(resolver().resolve(word, 0, LETTER, "none").foreground).toBe(0x909090);
  });

  test("inverse swaps the colors, the defaults too", () => {
    expect(resolver().resolve(FG.inverse, 0, LETTER, "none")).toMatchObject({
      foreground: 0x101010,
      background: 0xd0d0d0,
    });
  });

  test("a selection shows over a cell's own color, mixed with it, and undims the text", () => {
    const colors = resolver();
    expect(colors.resolve(0, BG.dim, LETTER, "selected")).toEqual({
      foreground: 0xd0d0d0,
      background: 0x304060,
      isDim: false,
    });
    expect(colors.resolve(0, red, LETTER, "selected").background).toBe(0x972030);
  });

  test("the cursor and search matches have colors of their own", () => {
    const colors = resolver();
    expect(colors.resolve(red, red, LETTER, "cursor")).toMatchObject({
      foreground: 0x101010,
      background: 0xffffff,
    });
    expect(colors.resolve(0, 0, LETTER, "match").background).toBe(MATCH_BACKGROUND);
  });

  test("colors a program set take the theme's place", () => {
    const colors = resolver(
      {},
      new Map([
        [1, 0x123456],
        [SPECIAL_COLORS.background, 0x202020],
      ]),
    );
    expect(colors.resolve(COLOR_MODE.palette16 | 1, 0, LETTER, "none").foreground).toBe(0x123456);
    expect(colors.background).toBe(0x202020);
  });

  test("text is made readable where a contrast is asked for, and shapes are left alone", () => {
    const light = resolver({ background: 0xffffff, foreground: 0x000000, minimumContrast: 4.5 });
    const yellow = COLOR_MODE.rgb | 0xffff00;
    const { foreground } = light.resolve(yellow, 0, LETTER, "none");
    expect(foreground).not.toBe(0xffff00);
    expect(light.resolve(yellow, 0, 0x2588, "none").foreground).toBe(0xffff00);
    // Dim text that fails is drawn opaque at a color that does not.
    expect(light.resolve(yellow, BG.dim, LETTER, "none").isDim).toBe(false);
  });
});
