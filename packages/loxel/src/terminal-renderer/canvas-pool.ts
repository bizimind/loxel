/**
 * Canvases already handed to the render worker, for terminals about to be shown. Handing one over
 * takes milliseconds of the main thread, more than everything else a terminal does there. And what
 * is drawn on a canvas for the first time, or for the first time at another size, is on display only
 * some frames later, with the panel blank until then. So some are made while the window is idle, a
 * few of them drawn on once at the sizes in use, and those that terminals give back are used again.
 */
import type { CanvasSize } from "./renderer-messages";

/** Made ahead, for a switch to a worktree with this many terminals on screen. */
const SPARE = 8;
/**
 * How many are kept ready at the last size asked for, and at the one before it. Another is as large
 * as the window, for a panel that grows to any size. Each holds as much of the GPU's memory as one on
 * display.
 */
const READY = [2, 1] as const;
const MAX_READY = 5;
/** How long the worker has to blank a canvas before another terminal shows on it. */
const SETTLE_MS = 200;

export interface PooledCanvas {
  /** Names it to the worker. */
  id: number;
  element: HTMLCanvasElement;
  /** What it was drawn on at; null for one that never was. */
  size: CanvasSize | null;
  /** Whether it was on display at that size before, so that what is drawn next shows at once. */
  isReady: boolean;
}

export interface CanvasPoolOptions {
  /** Give a new canvas to the worker. */
  handOver: (id: number, canvas: OffscreenCanvas) => void;
  /** Have the worker draw the background on a canvas at a size. */
  prepare: (id: number, size: CanvasSize) => void;
  drop: (id: number) => void;
  /** The size of a canvas that any panel of the window fits in. */
  largest: () => CanvasSize;
}

const covers = (size: CanvasSize | null, needed: CanvasSize): boolean =>
  size !== null && size.width >= needed.width && size.height >= needed.height;
const areaOf = (size: CanvasSize | null): number => (size ? size.width * size.height : Infinity);

const isSame = (one: CanvasSize | null, other: CanvasSize): boolean =>
  one?.width === other.width && one.height === other.height;

export class CanvasPool {
  /** The one given back or made last at the end. */
  private free: { canvas: PooledCanvas; since: number }[] = [];
  private sizes: CanvasSize[] = [];
  private lastId = 0;
  private fillRequest = 0;

  constructor(private readonly options: CanvasPoolOptions) {}

  /**
   * A canvas of this size, or, unless it has to be this one (`isExact`), a larger one that shows at
   * once what is drawn on it.
   */
  take(size: CanvasSize, isExact = false): PooledCanvas & { size: CanvasSize } {
    this.sizes = [size, ...this.sizes.filter((known) => !isSame(known, size))].slice(
      0,
      READY.length,
    );
    this.fillSoon();
    const settled = this.free.filter(({ since }) => performance.now() - since > SETTLE_MS);
    const [ready] = settled
      .map(({ canvas }) => canvas)
      .filter((canvas) => (isExact ? isSame(canvas.size, size) : covers(canvas.size, size)))
      .toSorted((one, other) => areaOf(one.size) - areaOf(other.size));
    const canvas = ready ?? settled.find((one) => !one.canvas.size)?.canvas ?? this.create();
    this.free = this.free.filter((one) => one.canvas !== canvas);
    return Object.assign(canvas, { isReady: ready !== undefined, size: canvas.size ?? size });
  }

  /** The worker blanks it meanwhile. */
  give(canvas: PooledCanvas): void {
    canvas.element.remove();
    canvas.element.style.clipPath = "";
    this.free.push({ canvas, since: performance.now() });
    this.dropOld();
  }

  private dropOld(): void {
    const ready = this.free.filter(({ canvas }) => canvas.size);
    for (const { canvas } of ready.slice(0, Math.max(0, ready.length - MAX_READY))) {
      this.free = this.free.filter((one) => one.canvas !== canvas);
      this.options.drop(canvas.id);
    }
  }

  /** Make what is missing one at a time, whenever the window has nothing to do. */
  fillSoon(): void {
    if (this.fillRequest || !this.missing()) return;
    this.fillRequest = requestIdleCallback(() => {
      this.fillRequest = 0;
      const missing = this.missing();
      if (!missing) return;
      const canvas = this.create();
      canvas.size = missing.size;
      if (missing.size) this.prepare(canvas, missing.size);
      this.free.push({ canvas, since: missing.size ? performance.now() : -Infinity });
      this.dropOld();
      this.fillSoon();
    });
  }

  /** What to make next: one ready at a size, or a spare. */
  private missing(): { size: CanvasSize | null } | null {
    const has = (isOne: (canvas: PooledCanvas) => boolean) =>
      this.free.filter(({ canvas }) => isOne(canvas)).length;
    const size = this.sizes.find(
      (used, index) => has((canvas) => isSame(canvas.size, used)) < READY[index]!,
    );
    if (size) return { size };
    const largest = this.options.largest();
    if (this.sizes.length > 0 && has((canvas) => covers(canvas.size, largest)) === 0) {
      return { size: largest };
    }
    return has((canvas) => canvas.size === null) < SPARE ? { size: null } : null;
  }

  /**
   * Draw on a canvas, and have the page show it in a corner of no size: only what was on display
   * once is there at once the next time.
   */
  private prepare({ id, element }: PooledCanvas, size: CanvasSize): void {
    Object.assign(element.style, { width: `${size.width}px`, height: `${size.height}px` });
    const corner = document.createElement("div");
    corner.className = "pointer-events-none fixed top-0 left-0 -z-10 h-px w-px overflow-hidden";
    corner.append(element);
    document.body.append(corner);
    this.options.prepare(id, size);
    setTimeout(() => corner.remove(), SETTLE_MS);
  }

  /** The worker is gone, and every canvas with it. */
  clear(): void {
    this.free = [];
  }

  private create(): PooledCanvas {
    const element = document.createElement("canvas");
    element.className = "pointer-events-none absolute top-0 left-0 max-w-none origin-top-left";
    element.width = 1;
    element.height = 1;
    const id = ++this.lastId;
    this.options.handOver(id, element.transferControlToOffscreen());
    return { id, element, size: null, isReady: false };
  }
}
