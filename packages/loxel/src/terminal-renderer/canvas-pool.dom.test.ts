import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { CanvasPool } from "./canvas-pool";

const SMALL = { width: 256, height: 256 };
const LARGE = { width: 1024, height: 768 };
const WINDOW = { width: 2048, height: 1280 };

let now = 0;
let idle: (() => void)[] = [];
let restore: (() => void)[] = [];

/** Let time pass, with the window idle. */
function rest(ms = 1000): void {
  now += ms;
  for (let task = idle.shift(); task; task = idle.shift()) task();
  now += ms;
}

beforeEach(() => {
  now = 10_000;
  idle = [];
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  const { requestIdleCallback: before } = globalThis;
  Object.assign(globalThis, { requestIdleCallback: (run: () => void) => idle.push(run) });
  const prototype = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  const { transferControlToOffscreen: transfer } = prototype;
  prototype.transferControlToOffscreen = () => ({});
  restore = [
    () => clock.mockRestore(),
    () => Object.assign(globalThis, { requestIdleCallback: before }),
    () => (prototype.transferControlToOffscreen = transfer),
  ];
});
afterEach(() => {
  for (const undo of restore) undo();
  document.body.replaceChildren();
});

function createPool() {
  const made: number[] = [];
  const prepared: [number, { width: number; height: number }][] = [];
  const dropped: number[] = [];
  const pool = new CanvasPool({
    handOver: (id) => made.push(id),
    prepare: (id, size) => prepared.push([id, size]),
    drop: (id) => dropped.push(id),
    largest: () => WINDOW,
  });
  return { pool, made, prepared, dropped };
}

describe("CanvasPool", () => {
  test("has canvases drawn on once at the last sizes and the window's, for what is shown next", () => {
    const { pool, prepared } = createPool();
    pool.take(SMALL);
    pool.take(LARGE);
    rest();
    expect(prepared.map(([, size]) => size)).toEqual([LARGE, LARGE, SMALL, WINDOW, WINDOW]);
    const small = pool.take(SMALL);
    expect(small).toMatchObject({ id: prepared[2]![0], isReady: true });
    expect([prepared[0]![0], prepared[1]![0]]).toContain(pool.take(LARGE).id);
  });

  test("gives a larger one that is ready rather than one that is not, unless it must fit", () => {
    const { pool } = createPool();
    pool.take(SMALL);
    rest();
    const odd = { width: 512, height: 1024 };
    expect(pool.take(odd, true)).toMatchObject({ size: odd, isReady: false });
    expect(pool.take(odd)).toMatchObject({ size: WINDOW, isReady: true });
  });

  test("gives a canvas again once the worker had time to blank it", () => {
    const { pool } = createPool();
    const canvas = pool.take(SMALL);
    pool.give(canvas);
    expect(pool.take(SMALL).id).not.toBe(canvas.id);
    now += 1000;
    expect(pool.take(SMALL).id).toBe(canvas.id);
  });

  test("keeps window-sized ones, and makes what is missing, when others are given back", () => {
    const { pool, prepared } = createPool();
    pool.take(SMALL);
    rest();
    const sizes = [256, 512, 768, 1024, 1280].map((height) => ({ width: 512, height }));
    const taken = sizes.map((size) => pool.take(size, true));
    rest();
    for (const canvas of taken) pool.give(canvas);
    for (let terminal = 0; terminal < 2; terminal++) {
      const canvas = pool.take({ width: 2000, height: 1200 });
      expect(canvas).toMatchObject({ size: WINDOW, isReady: true });
    }
    // Nothing is taken from here on, and still there is one again.
    const before = prepared.length;
    rest();
    expect(prepared.slice(before).map(([, size]) => size)).toContainEqual(WINDOW);
  });

  test("gives one as ready only once it was drawn on", () => {
    const { pool, prepared } = createPool();
    pool.take(SMALL);
    idle.shift()!();
    now += 1000;
    expect(prepared).toEqual([]);
    expect(pool.take(SMALL).isReady).toBe(false);
  });

  test("keeps only a few of those given back", () => {
    const { pool, dropped } = createPool();
    const canvases = Array.from({ length: 8 }, () => pool.take(LARGE));
    for (const canvas of canvases) pool.give(canvas);
    // Not in the middle of a change of the layout.
    expect(dropped).toEqual([]);
    rest();
    // Two of them, and two more for those of the window's size made meanwhile.
    expect(dropped).toEqual(canvases.slice(0, 4).map(({ id }) => id));
  });
});
