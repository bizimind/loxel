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
    expect(prepared.map(([, size]) => size)).toEqual([LARGE, LARGE, SMALL, WINDOW]);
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

  test("keeps only a few of those given back", () => {
    const { pool, dropped } = createPool();
    const canvases = Array.from({ length: 8 }, () => pool.take(LARGE));
    for (const canvas of canvases) pool.give(canvas);
    expect(dropped).toEqual(canvases.slice(0, 3).map(({ id }) => id));
  });
});
