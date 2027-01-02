import { afterAll, beforeAll, expect, jest, spyOn, test } from "bun:test";

import { terminalRenderer, type ViewListener } from "./renderer-client";
import type { FromRenderer, ToRenderer } from "./renderer-messages";
import type { TerminalLook } from "./terminal-look";

/** Render workers, which only remember the canvases they were given. */
class FakeWorker extends EventTarget {
  static readonly all: FakeWorker[] = [];
  readonly canvases = new Set<number>();
  /** The canvas each view was last to be drawn on. */
  readonly shownOn = new Map<number, number>();

  constructor() {
    super();
    FakeWorker.all.push(this);
  }
  postMessage(message: ToRenderer): void {
    if (message.type === "canvas") this.canvases.add(message.id);
    if (message.type === "show") this.shownOn.set(message.view, message.canvas);
  }
  terminate(): void {}
  say(message: FromRenderer): void {
    this.dispatchEvent(new MessageEvent("message", { data: message }));
  }
}

const SIZE = { width: 256, height: 256 };
const LARGE = { width: 1024, height: 768 };
let now = 0;
const pass = (ms: number) => {
  now += ms;
  jest.advanceTimersByTime(ms);
};
let undo: () => void;

beforeAll(() => {
  const prototype = HTMLCanvasElement.prototype as unknown as Record<string, unknown>;
  const { Worker, requestIdleCallback } = globalThis;
  const { transferControlToOffscreen } = prototype;
  Object.assign(globalThis, { Worker: FakeWorker, requestIdleCallback: () => 0 });
  prototype.transferControlToOffscreen = () => ({});
  const base = document.createElement("base");
  base.href = "http://localhost/";
  document.head.append(base);
  jest.useFakeTimers();
  const clock = spyOn(performance, "now").mockImplementation(() => now);
  undo = () => {
    clock.mockRestore();
    jest.useRealTimers();
    base.remove();
    Object.assign(globalThis, { Worker, requestIdleCallback });
    prototype.transferControlToOffscreen = transferControlToOffscreen;
  };
});
afterAll(() => undo());

const listener: ViewListener = {
  onWarm() {},
  onReleased() {},
  onMessage() {},
  onRestart() {},
  onUnavailable() {},
};

test("a worker's canvases go with it, also those about to be replaced", () => {
  terminalRenderer.setLook({} as TerminalLook);
  const mount = (terminalId: string) =>
    terminalRenderer.mount({ terminalId, socketUrl: "ws://test" }, listener)!;
  const first = mount("first");
  first.show(SIZE);
  first.changeCanvas(LARGE, true);
  const [worker] = FakeWorker.all;
  const [view, canvas] = [...worker!.shownOn][0]!;
  worker!.say({ type: "drawn", view, canvas });
  // The new one takes the old one's place in a moment, which the worker does not live to see.
  worker!.say({ type: "restart", reason: "a test" });
  pass(1000);
  pass(1000);

  const next = FakeWorker.all.at(-1)!;
  expect(next).not.toBe(worker);
  for (const terminalId of ["second", "third"]) mount(terminalId).show(SIZE);
  const used = [...next.shownOn.values()];
  expect(used).toHaveLength(2);
  expect(used.filter((id) => !next.canvases.has(id))).toEqual([]);
});
