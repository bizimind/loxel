import { describe, expect, test } from "bun:test";

import { TextInk } from "./text-ink";

/** A canvas with four renderings, picked by the green channel. */
const byGreen = (color: number) => (color >> 14) & 3;

describe("TextInk", () => {
  test("keeps one grey for each rendering", () => {
    expect(new TextInk(byGreen).greys).toEqual([0, 73, 146, 219]);
    expect(new TextInk(() => 7).greys).toEqual([0]);
  });

  test("finds the rendering a color is drawn in, asking once for colors alike", () => {
    const asked: number[] = [];
    const ink = new TextInk((color) => {
      asked.push(color);
      return byGreen(color);
    });
    asked.length = 0;
    expect(ink.of(0xff0000)).toBe(0);
    expect(ink.of(0x00ff00)).toBe(3);
    expect(ink.of(0x00fe01)).toBe(3);
    expect(asked).toHaveLength(2);
  });

  test("has asked for every color once it is warm", () => {
    let asked = 0;
    const ink = new TextInk((color) => {
      asked++;
      return byGreen(color);
    });
    const greys = asked;
    for (const _ of ink.warmUp());
    expect(asked - greys).toBe(512);
    expect(ink.of(0x12ab34)).toBe(2);
    expect(asked - greys).toBe(512);
  });

  test("takes the nearest grey for a color drawn like none", () => {
    const ink = new TextInk((color) => {
      const isGrey = color % 0x010101 === 0;
      return isGrey ? byGreen(color) : -1;
    });
    expect(ink.of(0xffff00)).toBe(3);
    expect(ink.of(0x0000ff)).toBe(0);
  });
});
