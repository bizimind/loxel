import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { Terminal } from "@xterm/xterm";

/** The WebGL addons the terminals loaded, by terminal id, and whether each was disposed. */
const addons = new Map<string, { disposed: boolean }>();
let loadingFor = "";

mock.module("@xterm/addon-webgl", () => ({
  WebglAddon: class {
    state = { disposed: false };
    constructor() {
      addons.set(loadingFor, this.state);
    }
    onContextLoss() {}
    setRowTransform() {}
    dispose() {
      this.state.disposed = true;
    }
  },
}));

const { createWebglRenderer } = await import("./webgl-renderer");

/** A terminal open on screen, enough for the renderer: an element with no canvases, loadAddon. */
function terminal(): Terminal {
  const element = document.createElement("div");
  return { element, loadAddon: () => {}, refresh: () => {}, rows: 24 } as unknown as Terminal;
}

function renderer(id: string) {
  const term = terminal();
  const webgl = createWebglRenderer(term, id, () => {});
  return {
    show: () => {
      loadingFor = id;
      webgl.setShown(true);
    },
    hide: () => webgl.setShown(false),
    detach: () => webgl.detach(),
  };
}

/** Idle callbacks the code under test queued, run on demand. */
let idle: IdleRequestCallback[] = [];
const runIdle = () => {
  const queued = idle;
  idle = [];
  for (const callback of queued) callback({ didTimeout: false, timeRemaining: () => 50 });
};

let now = 0;
const live: ReturnType<typeof renderer>[] = [];

beforeEach(() => {
  addons.clear();
  idle = [];
  globalThis.requestIdleCallback = (callback) => {
    idle.push(callback);
    return idle.length;
  };
  spyOn(performance, "now").mockImplementation(() => ++now);
});

afterEach(() => {
  for (const r of live.splice(0)) r.detach();
  mock.restore();
});

function make(count: number) {
  const made = Array.from({ length: count }, (_, i) => renderer(`t${i}`));
  live.push(...made);
  return made;
}

describe("WebGL context budget", () => {
  test("a hidden terminal keeps its WebGL renderer while the window is within the budget", () => {
    const [a] = make(1);
    a!.show();
    a!.hide();
    runIdle();

    expect(addons.get("t0")?.disposed).toBe(false);
  });

  test("over the budget, the terminals hidden longest give up theirs, once the window is idle", () => {
    const terminals = make(14);
    for (const t of terminals) t.show();
    // Hidden in this order: t0 first, so it has been hidden longest
    for (const t of terminals.slice(0, 4)) t.hide();
    expect(addons.get("t0")?.disposed).toBe(false);

    runIdle();

    expect(addons.get("t0")?.disposed).toBe(true);
    expect(addons.get("t1")?.disposed).toBe(true);
    expect(addons.get("t2")?.disposed).toBe(false);
    expect(addons.get("t3")?.disposed).toBe(false);
    // Shown terminals keep theirs
    expect(addons.get("t13")?.disposed).toBe(false);
  });

  test("terminals closed before the window is idle leave the rest within the budget alone", () => {
    const terminals = make(13);
    for (const t of terminals) t.show();
    for (const t of terminals.slice(0, 5)) t.hide();
    // Two shown terminals close before the idle pass: 11 left
    terminals[11]!.detach();
    terminals[12]!.detach();

    runIdle();

    for (const id of ["t0", "t1", "t2", "t3", "t4"]) expect(addons.get(id)?.disposed).toBe(false);
  });

  test("a terminal shown again before the window is idle keeps its renderer", () => {
    const terminals = make(13);
    for (const t of terminals) t.show();
    terminals[0]!.hide();
    terminals[0]!.show();

    runIdle();

    expect(addons.get("t0")?.disposed).toBe(false);
  });
});
