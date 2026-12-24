import { describe, expect, test } from "bun:test";

import { type SplitNode, layoutMap } from "./layout-map";

const group = (id: string, size?: number): SplitNode => ({ data: { id }, size });
const split = (size: number, ...data: SplitNode[]): SplitNode => ({ size, data });
const map = (root: SplitNode, sideBySide = true) => layoutMap(root, sideBySide, (id) => id);

describe("layoutMap", () => {
  test("draws a group that spans rows in each of them", () => {
    expect(map(split(0, group("a", 600), split(400, group("b", 200), group("c", 300))))).toEqual({
      layout: ["a b", "a c"],
      columns: ["60%", "40%"],
      rows: ["40%", "60%"],
    });
  });

  test("draws a group that spans columns, under a stacked root", () => {
    expect(map(split(0, split(700, group("a", 1), group("b", 1)), group("c", 300)), false)).toEqual(
      { layout: ["a b", "c c"], columns: ["50%", "50%"], rows: ["70%", "30%"] },
    );
  });

  test("gives splits that do not line up a row each, and joins ones that nearly do", () => {
    const columns = (left: number, right: number) =>
      split(
        0,
        split(1, group("a", left), group("b", 1000 - left)),
        split(1, group("c", right), group("d", 1000 - right)),
      );
    expect(map(columns(300, 600))).toMatchObject({
      layout: ["a c", "b c", "b d"],
      rows: ["30%", "30%", "40%"],
    });
    expect(map(columns(500, 502))).toMatchObject({ layout: ["a c", "b d"], rows: ["50%", "50%"] });
  });

  test("handles one group, none, and a layout saved with no sizes", () => {
    expect(map(split(0, group("a", 5)))).toEqual({
      layout: ["a"],
      columns: ["100%"],
      rows: ["100%"],
    });
    expect(map(split(0))).toEqual({ layout: [], columns: [], rows: [] });
    expect(map(split(0, group("a", 0), group("b", 0)))).toMatchObject({
      layout: ["a b"],
      columns: ["50%", "50%"],
    });
  });
});
