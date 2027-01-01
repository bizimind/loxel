import { expect, test } from "bun:test";

import { pagesToUnload } from "./plugin-page-budget";
import type { PluginPageEntry } from "./plugin-pages";

const page = (key: string, hiddenSince: number | null, webContentsId: number | null = null) =>
  ({
    key,
    panel: "plugin:demo/main",
    worktree: null,
    input: null,
    slot: null,
    webContentsId,
    loaded: true,
    hiddenSince,
  }) satisfies PluginPageEntry;

test("unloads the pages hidden longest, until the rest fit", () => {
  const pages = [page("old", 1, 1), page("middle", 2, 2), page("recent", 3, 3)];
  const memory = new Map([
    [1, 50],
    [2, 50],
    [3, 50],
  ]);
  expect(pagesToUnload(pages, memory, 150)).toEqual([]);
  expect(pagesToUnload(pages, memory, 149)).toEqual(["old"]);
  expect(pagesToUnload(pages, memory, 50)).toEqual(["middle", "old"]);
});

test("a page larger than the whole budget is unloaded", () => {
  expect(pagesToUnload([page("large", 1, 1)], new Map([[1, 500]]), 400)).toEqual(["large"]);
});

test("never unloads a page on screen, and doesn't count it or an unloaded one", () => {
  const memory = new Map([[1, 1000]]);
  const unloaded = { ...page("unloaded", 1, 1), loaded: false };
  expect(pagesToUnload([page("shown", null, 1), unloaded], memory, 10)).toEqual([]);
});

test("a page that can't be measured yet still counts", () => {
  const pages = Array.from({ length: 6 }, (_, i) => page(`page-${i}`, i));
  expect(pagesToUnload(pages, new Map())).toEqual(["page-1", "page-0"]);
});
