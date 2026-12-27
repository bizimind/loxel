import { expect, test } from "bun:test";

import { formatBytes, formatCpu, formatRate } from "./format-usage";

test("formatBytes uses the largest unit that keeps the number short", () => {
  const MB = 1024 ** 2;
  expect(
    [0, 5 * MB, 280 * MB, 1000 * MB, 1.6 * 1024 * MB, 128 * 1024 * MB].map(formatBytes),
  ).toEqual(["0 KB", "5 MB", "280 MB", "1 GB", "1.6 GB", "128 GB"]);
});

test("formatCpu shows decimals only for small use", () => {
  expect([0, 0.04, 3.21, 237.6].map(formatCpu)).toEqual(["0%", "0%", "3.2%", "238%"]);
});

test("formatRate is per second", () => {
  expect([0, 12 * 1024 ** 2].map(formatRate)).toEqual(["0 KB/s", "12 MB/s"]);
});
