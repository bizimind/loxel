import { describe, expect, test } from "bun:test";

import { blankRow } from "@/terminal-screen/screen-row";

import { LineCache } from "./line-cache";

const page = (request: number, first: number, count: number, generation = 1) => ({
  request,
  generation,
  historyStart: 0,
  first,
  rows: Array.from({ length: count }, () => blankRow(2)),
});

function createCache() {
  const requests: [number, number][] = [];
  const cache = new LineCache((first, count) => requests.push([first, count]));
  return { cache, requests };
}

describe("LineCache", () => {
  test("asks once for the pages that hold the lines, and not again for what it has", () => {
    const { cache, requests } = createCache();
    cache.want(150, 320, 1);
    cache.want(160, 300, 1);
    expect(requests).toEqual([
      [100, 100],
      [200, 100],
      [300, 100],
    ]);
    expect(cache.receive(page(2, 200, 100), 200)).toBe(true);
    cache.want(200, 300, 1);
    expect(requests).toHaveLength(3);
    expect(cache.get(250)).not.toBeNull();
    expect(cache.get(150)).toBeNull();
  });

  test("lines of an older numbering are dropped, and answers about them ignored", () => {
    const { cache, requests } = createCache();
    cache.want(0, 100, 1);
    cache.receive(page(1, 0, 100), 0);
    cache.want(0, 100, 2);
    expect(cache.get(50)).toBeNull();
    expect(cache.receive(page(1, 0, 100, 1), 0)).toBe(false);
    expect(cache.receive(page(2, 0, 100, 1), 0)).toBe(false);
    expect(requests).toHaveLength(2);
  });

  test("what left the screen shows until the host's own arrives", () => {
    const { cache } = createCache();
    const seen = blankRow(3);
    cache.want(0, 100, 1);
    cache.remember(40, seen);
    expect(cache.get(40)).toBe(seen);
    cache.receive(page(1, 0, 100), 0);
    expect(cache.get(40)).not.toBe(seen);
  });

  test("keeps the lines around the one looked at", () => {
    const { cache } = createCache();
    for (let first = 0; first < 5000; first += 100) {
      cache.want(first, first + 100, 1);
      cache.receive(page(first / 100 + 1, first, 100), first);
    }
    expect(cache.get(4950)).not.toBeNull();
    expect(cache.get(100)).toBeNull();
  });

  test("asks again after the connection was lost", () => {
    const { cache, requests } = createCache();
    cache.want(0, 100, 1);
    cache.forgetRequests();
    cache.want(0, 100, 1);
    expect(requests).toHaveLength(2);
  });
});
