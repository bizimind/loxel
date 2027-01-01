/** What draws terminals on a GPU: one device, or one context, for the whole window. */
import type { GlyphAtlas } from "./glyph-atlas";
import type { CellMetrics } from "./terminal-look";

/** Words of a rectangle: left and top, width and height, and its color. */
export const RECT_WORDS = 3;

/** One terminal's picture, which a backend keeps on its GPU between frames. */
export interface Picture {
  cols: number;
  rows: number;
  metrics: CellMetrics;
  /** `PAINTED_WORDS` for each cell. */
  cells: Uint32Array<ArrayBuffer>;
  /** Rows of `cells` that changed since the last frame, end excluded; none when equal. */
  dirtyFrom: number;
  dirtyTo: number;
  /** `UNDERLINE_WORDS` each. */
  underlines: Uint32Array<ArrayBuffer>;
  /** `RECT_WORDS` each, drawn over everything: the cursor, outlines, the scrollbar. */
  rects: Uint32Array<ArrayBuffer>;
  /** 0xRRGGBB, behind cells without a color of their own. */
  background: number;
}

/**
 * Canvases come in steps of this many device pixels, and the picture takes their top left part: the
 * browser lays out the whole page when a canvas gets another size, which a panel being resized would
 * have it do all the time.
 */
const SIZE_STEP = 256;

/** The size for a side of a canvas that is `current` long, to hold a picture `needed` long. */
const roomFor = (current: number, needed: number): number =>
  current >= needed && current <= needed + SIZE_STEP * 2
    ? current
    : Math.ceil(needed / SIZE_STEP) * SIZE_STEP;

/** Have `canvas` hold a picture of this size. */
export function makeRoom(canvas: OffscreenCanvas, width: number, height: number): void {
  const [wide, tall] = [roomFor(canvas.width, width), roomFor(canvas.height, height)];
  if (canvas.width !== wide) canvas.width = wide;
  if (canvas.height !== tall) canvas.height = tall;
}

/** A panel's canvas, as a backend draws to it. */
export interface GpuSurface {
  /** The size of the picture in device pixels: a whole number of cells. */
  resize(width: number, height: number): void;
  dispose(): void;
}

export interface GpuBackend {
  readonly kind: "webgpu" | "webgl2";
  createSurface(canvas: OffscreenCanvas): GpuSurface;
  /** Draw each picture on its surface, all in one submission. */
  draw(frames: readonly { surface: GpuSurface; picture: Picture }[], atlas: GlyphAtlas): void;
  /** Bytes of GPU memory the glyph atlas takes. */
  readonly atlasBytes: number;
  dispose(): void;
}

/** Called once if the backend can no longer draw: its device or context was lost. */
export type OnBackendLost = (reason: string) => void;

export const colorChannels = (color: number): [number, number, number] => [
  ((color >> 16) & 0xff) / 255,
  ((color >> 8) & 0xff) / 255,
  (color & 0xff) / 255,
];
