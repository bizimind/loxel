import { describe, expect, test } from "bun:test";

import { encodeMouse, type MouseReport } from "./mouse-report";

const report = (changes: Partial<MouseReport>): MouseReport => ({
  action: "down",
  button: 0,
  column: 5,
  row: 3,
  x: 41,
  y: 50,
  shift: false,
  alt: false,
  ctrl: false,
  ...changes,
});

describe("encodeMouse", () => {
  test("each tracking mode hears of its own events", () => {
    const move = report({ action: "move", button: 3 });
    const drag = report({ action: "move" });
    const up = report({ action: "up" });
    const heard = (tracking: Parameters<typeof encodeMouse>[1]) =>
      [report({}), up, drag, move].map((each) => encodeMouse(each, tracking, "sgr") !== null);
    expect(heard("none")).toEqual([false, false, false, false]);
    expect(heard("x10")).toEqual([true, false, false, false]);
    expect(heard("vt200")).toEqual([true, true, false, false]);
    expect(heard("drag")).toEqual([true, true, true, false]);
    expect(heard("any")).toEqual([true, true, true, true]);
  });

  test.each([
    ["a press", {}, "\x1b[<0;5;3M"],
    ["a release", { action: "up" }, "\x1b[<0;5;3m"],
    ["a right click with modifiers", { button: 2, alt: true, ctrl: true }, "\x1b[<26;5;3M"],
    ["a drag", { action: "move" }, "\x1b[<32;5;3M"],
    ["the wheel", { action: "wheel-up", button: 3 }, "\x1b[<64;5;3M"],
    ["the wheel down", { action: "wheel-down", button: 3, shift: true }, "\x1b[<69;5;3M"],
  ] as const)("%s, in SGR", (_name, changes, expected) => {
    expect(encodeMouse(report(changes), "any", "sgr")).toBe(expected);
  });

  test("the old encoding packs bytes, and cannot say what was released or is far out", () => {
    expect(encodeMouse(report({}), "any", "default")).toBe("\x1b[M %#");
    expect(encodeMouse(report({ action: "up" }), "any", "default")).toBe("\x1b[M#%#");
    expect(encodeMouse(report({ column: 224 }), "any", "default")).toBeNull();
  });

  test("pixels, for programs that want them", () => {
    expect(encodeMouse(report({}), "any", "sgr-pixels")).toBe("\x1b[<0;41;50M");
  });
});
