/**
 * Makes everything the benchmark measures worse on purpose, to show that each row would notice:
 *
 *   BENCH_SLOW=1 bun scripts/bench-terminal/check.ts --runs 1
 *
 * Every row that can fail then does. The glyph atlas (B11) cannot: its layers are bounded below the
 * budget.
 */
import type { TerminalRenderer } from "../../src/terminal-renderer/renderer";

export const IS_SABOTAGED = process.env.BENCH_SLOW === "1";

function burn(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end);
}

/** Runs in the page: terminals take its main thread a frame's time with every message. */
export function sabotagePage(): void {
  // Called with its worker as `this` below.
  // oxlint-disable-next-line typescript/unbound-method
  const original = Worker.prototype.addEventListener;
  Worker.prototype.addEventListener = function addEventListener(
    this: Worker,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type === "message") {
      original.call(this, type, () => {
        const end = performance.now() + 20;
        while (performance.now() < end);
      });
    }
    original.call(this, type, listener, options);
  } as typeof original;
}

/** Runs in the render worker. */
export function sabotageWorker(): void {
  const { terminalRenderer: renderer } = globalThis as unknown as {
    terminalRenderer: TerminalRenderer;
  };
  type Method = (...args: unknown[]) => unknown;
  const inside = renderer as unknown as Record<"mount" | "rateOf", Method> & {
    receiveBinary: Method;
    created: number;
    backend: { draw: Method; device?: GPUDevice; gl?: WebGL2RenderingContext } | null;
  };
  const wait = (ms: number) => {
    const end = performance.now() + ms;
    while (performance.now() < end);
  };
  const { mount, receiveBinary } = inside;
  // Each frame takes long to draw.
  const slowed = new Set<object>();
  setInterval(() => {
    const { backend } = inside;
    if (!backend || slowed.has(backend)) return;
    slowed.add(backend);
    const draw = backend.draw.bind(backend);
    backend.draw = (...args) => {
      wait(12);
      draw(...args);
    };
  }, 100);
  // Hidden terminals leak, and go on streaming.
  const leaked: Uint8Array[] = [];
  inside.mount = (...args) => {
    leaked.push(new Uint8Array(100 * 1024).fill(1));
    Object.assign(globalThis, { leaked });
    return mount.apply(renderer, args);
  };
  inside.rateOf = () => 30;
  // What arrives is late, and now and then everything stops.
  inside.receiveBinary = (...args) =>
    void setTimeout(() => receiveBinary.apply(renderer, args), 250);
  setInterval(() => wait(600), 2500);
  // The GPU is lost once.
  setTimeout(() => {
    inside.backend?.device?.destroy();
    inside.backend?.gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }, 5000);
}

/** Runs in the host's measurement: a frame costs more, and says more, than it has to. */
export function sabotageFrame(): void {
  burn(1);
}
