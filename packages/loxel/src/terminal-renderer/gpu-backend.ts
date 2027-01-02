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
 * A panel's canvas, as a backend draws to it: from its top left corner, as much of the picture as
 * fits, and the background around it.
 */
export interface GpuSurface {
  /**
   * Let go of everything but the canvas, which is left with nothing but a background, 0xRRGGBB, for
   * whoever gets it next.
   */
  dispose(background: number): void;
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
