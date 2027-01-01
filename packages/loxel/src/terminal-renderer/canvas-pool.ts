/**
 * Canvases already handed to the render worker, for terminals about to be shown: handing one over
 * takes milliseconds of the main thread, more than everything else a terminal does there. Some are
 * made while the window is idle, and the ones terminals give back are used again.
 */

/** Ready for a switch to a worktree with this many terminals on screen. */
const SPARE = 8;
const MAX_KEPT = 32;
/** How long the worker has to blank a canvas before another terminal shows on it. */
const SETTLE_MS = 200;

export interface PooledCanvas {
  /** Names it to the worker. */
  id: number;
  element: HTMLCanvasElement;
}

export class CanvasPool {
  private free: { canvas: PooledCanvas; since: number }[] = [];
  private lastId = 0;
  private fillRequest = 0;

  constructor(
    /** Give a new canvas to the worker. */
    private readonly handOver: (id: number, canvas: OffscreenCanvas) => void,
    private readonly drop: (id: number) => void,
  ) {}

  take(): PooledCanvas {
    this.fillSoon();
    const ready = this.free.findIndex(({ since }) => performance.now() - since > SETTLE_MS);
    if (ready >= 0) return this.free.splice(ready, 1)[0]!.canvas;
    return this.create();
  }

  give(canvas: PooledCanvas): void {
    canvas.element.remove();
    if (this.free.length < MAX_KEPT) this.free.push({ canvas, since: performance.now() });
    else this.drop(canvas.id);
  }

  /** Make spare canvases one at a time, whenever the window has nothing to do. */
  fillSoon(): void {
    if (this.fillRequest || this.free.length >= SPARE) return;
    this.fillRequest = requestIdleCallback(() => {
      this.fillRequest = 0;
      if (this.free.length < SPARE) this.free.push({ canvas: this.create(), since: -Infinity });
      this.fillSoon();
    });
  }

  /** The worker is gone, and every canvas with it. */
  clear(): void {
    this.free = [];
  }

  private create(): PooledCanvas {
    const element = document.createElement("canvas");
    element.className =
      "pointer-events-none absolute top-0 left-0 origin-top-left object-none object-left-top";
    element.width = 1;
    element.height = 1;
    const id = ++this.lastId;
    this.handOver(id, element.transferControlToOffscreen());
    return { id, element };
  }
}
