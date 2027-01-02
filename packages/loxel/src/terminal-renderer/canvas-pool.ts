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
 * How many are kept ready at the last size asked for, and at the one before it. Others are as large
 * as the window, for panels that grow to any size: two, since a tab that moves to another group makes
 * the one it hides there grow too. Each holds as much of the GPU's memory as one on display.
 */
const READY = [2, 1] as const;
const READY_LARGEST = 2;
const MAX_READY = 6;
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
  /** The one given back or made last at the end, and since when the worker is busy with it. */
  private free: { canvas: PooledCanvas; since: number }[] = [];
  private sizes: CanvasSize[] = [];
  private lastId = 0;
  private fillRequest = 0;
  /** Made, and not yet shown in the corner. */
  private unprepared: PooledCanvas[] = [];
  /** Where canvases are on display before a terminal needs them, without being seen. */
  private corner: HTMLElement | null = null;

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
    this.fillSoon();
  }

  private surplus(): number {
    return Math.max(0, this.free.filter(({ canvas }) => canvas.size).length - MAX_READY);
  }

  /** Let go of the oldest that are ready, those at sizes in use last. */
  private dropOld(): void {
    const surplus = this.surplus();
    if (surplus === 0) return;
    const ready = this.free.filter(({ canvas }) => canvas.size);
    const needed = new Set(
      this.needs().flatMap(({ count, isMet }) =>
        ready.filter(({ canvas }) => isMet(canvas)).slice(-count),
      ),
    );
    const byNeed = [
      ...ready.filter((one) => !needed.has(one)),
      ...ready.filter((one) => needed.has(one)),
    ];
    for (const { canvas } of byNeed.slice(0, surplus)) {
      this.free = this.free.filter((one) => one.canvas !== canvas);
      canvas.element.remove();
      this.options.drop(canvas.id);
    }
  }

  /** The sizes to have canvases ready at, and how many of each. */
  private needs(): { size: CanvasSize; count: number; isMet: (canvas: PooledCanvas) => boolean }[] {
    if (this.sizes.length === 0) return [];
    const largest = this.options.largest();
    return [
      ...this.sizes.map((size, index) => ({
        size,
        count: READY[index]!,
        isMet: (canvas: PooledCanvas) => isSame(canvas.size, size),
      })),
      { size: largest, count: READY_LARGEST, isMet: (canvas) => covers(canvas.size, largest) },
    ];
  }

  /**
   * Make what is missing one at a time, and let go of what is too many, whenever the window has
   * nothing to do: either takes milliseconds.
   */
  fillSoon(): void {
    if (this.fillRequest || (!this.missing() && this.surplus() === 0)) return;
    this.fillRequest = requestIdleCallback(() => {
      this.fillRequest = 0;
      const missing = this.missing();
      if (missing) {
        const canvas = this.create();
        canvas.size = missing.size;
        if (missing.size) this.unprepared.push(canvas);
        this.free.push({ canvas, since: missing.size ? Infinity : -Infinity });
      }
      this.dropOld();
      if (!this.missing()?.size) this.prepare();
      this.fillSoon();
    });
  }

  /** What to make next: one ready at a size, or a spare. */
  private missing(): { size: CanvasSize | null } | null {
    const count = (isOne: (canvas: PooledCanvas) => boolean) =>
      this.free.filter(({ canvas }) => isOne(canvas)).length;
    const need = this.needs().find((one) => count(one.isMet) < one.count);
    if (need) return need;
    return count((canvas) => canvas.size === null) < SPARE ? { size: null } : null;
  }

  /**
   * Draw on the canvases just made, and have the page show them in a corner of no size: only what
   * was on display once is there at once the next time. All of them in one step, and for as long as
   * they are free, since each change has the browser lay out the page.
   */
  private prepare(): void {
    if (this.unprepared.length === 0) return;
    this.corner ??= document.createElement("div");
    this.corner.className =
      "pointer-events-none fixed top-0 left-0 -z-10 h-px w-px overflow-hidden";
    for (const { id, element, size } of this.unprepared) {
      const free = this.free.find(({ canvas }) => canvas.id === id);
      if (!size || !free) continue;
      free.since = performance.now();
      Object.assign(element.style, { width: `${size.width}px`, height: `${size.height}px` });
      this.corner.append(element);
      this.options.prepare(id, size);
    }
    this.unprepared = [];
    if (!this.corner.isConnected) document.body.append(this.corner);
  }

  /** The worker is gone, and every canvas with it. */
  clear(): void {
    this.free = [];
    this.unprepared = [];
    this.corner?.replaceChildren();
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
