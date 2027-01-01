/**
 * Shared shelf-packed RGBA8 glyph texture atlas for the render worker.
 *
 * - Single 2048x2048 RGBA8 texture = 16 MB GPU memory (strictly <= 64 MB budget B11, even at 64
 *   visible terminals with mixed scripts and color emoji!).
 * - Rasterizes glyphs inside the worker using `OffscreenCanvas` 2D with an explicit `normal` or
 *   `italic` style (fixing Electron 45's Chromium font parsing bug without build patches).
 * - Uses whole-pixel cell metrics (`Math.round(advance * dpr)`) and first-class custom glyphs for
 *   box-drawing & block art (`custom-glyphs.ts`).
 * - Tracks newly rasterized dirty rects so the GPU backend uploads only changed pixels via
 *   `queue.writeTexture` / `gl.texSubImage2D`.
 */
import { drawCustomGlyph, isCustomGlyphCodePoint } from "./custom-glyphs";

export const ATLAS_SIZE = 2048;
export const ATLAS_BYTES = ATLAS_SIZE * ATLAS_SIZE * 4; // 16 MB

export interface CellMetrics {
  /** Whole device pixels per cell. */
  cellWidthPx: number;
  cellHeightPx: number;
  /** CSS pixels per cell (`cellWidthPx / dpr`). */
  cellWidthCss: number;
  cellHeightCss: number;
  /** Baseline Y offset from top of cell in device pixels. */
  baselinePx: number;
  dpr: number;
}

export interface GlyphEntry {
  /** Atlas pixel coordinates. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Draw offset within cell in device pixels. */
  offsetX: number;
  offsetY: number;
  /** True for full-color emoji (shader uses atlas RGB directly instead of tinting by fg). */
  isColor: boolean;
}

export interface AtlasDirtyRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AtlasFontConfig {
  fontFamily: string;
  fontSizeCss: number;
  fontWeight: string;
  fontWeightBold: string;
  lineHeight: number;
  dpr: number;
}

/** Detect likely color emoji sequences so the shader preserves their native RGBA colors. */
function isLikelyColorEmoji(chars: string): boolean {
  if (!chars) return false;
  const cp = chars.codePointAt(0) ?? 0;
  // Exclude standard box/block/math/arrows/punctuation
  if (cp < 0x2000) return false;
  if (cp >= 0x2500 && cp <= 0x25ff) return false; // box/block/geometric
  if (cp >= 0x2800 && cp <= 0x28ff) return false; // braille
  if (cp >= 0x3000 && cp <= 0x9fff) return false; // CJK
  if (cp >= 0xac00 && cp <= 0xd7af) return false; // Hangul
  if (cp >= 0xe000 && cp <= 0xf8ff) return false; // PUA / Powerline / Nerd Fonts
  if (cp >= 0x1f000) return true; // SMP Emoji, flags, pictographs
  // BMP emoji blocks (e.g. ✨ 2728, ✅ 2705, ❌ 274C, ⚠️ 26A0, ⚡ 26A1) or variation selector-16
  if (chars.includes("\ufe0f")) return true;
  if (cp >= 0x2600 && cp <= 0x27bf && cp !== 0x2713 && cp !== 0x2717 && cp !== 0x279c) {
    return true;
  }
  return false;
}

export class GlyphAtlas {
  readonly canvas: OffscreenCanvas;
  private readonly ctx: OffscreenCanvasRenderingContext2D;
  private readonly entries = new Map<string, GlyphEntry>();
  private dirtyRects: AtlasDirtyRect[] = [];
  private fullUploadNeeded = true;
  private cursorX = 1;
  private cursorY = 1;
  private shelfHeight = 0;
  private config: AtlasFontConfig;
  metrics: CellMetrics;
  /** Monotonic counter bumped whenever the atlas resets so callers know to re-query entries. */
  generation = 1;

  constructor(config: AtlasFontConfig) {
    this.canvas = new OffscreenCanvas(ATLAS_SIZE, ATLAS_SIZE);
    const ctx = this.canvas.getContext("2d", { willReadFrequently: false });
    if (!ctx) throw new Error("Failed to create 2D context for GlyphAtlas");
    this.ctx = ctx;
    this.config = { ...config };
    this.metrics = this.measureMetrics();
  }

  get memoryBytes(): number {
    return ATLAS_BYTES;
  }

  get glyphCount(): number {
    return this.entries.size;
  }

  updateConfig(next: AtlasFontConfig): boolean {
    if (
      next.fontFamily === this.config.fontFamily &&
      next.fontSizeCss === this.config.fontSizeCss &&
      next.fontWeight === this.config.fontWeight &&
      next.fontWeightBold === this.config.fontWeightBold &&
      next.lineHeight === this.config.lineHeight &&
      next.dpr === this.config.dpr
    ) {
      return false;
    }
    this.config = { ...next };
    this.metrics = this.measureMetrics();
    this.reset();
    return true;
  }

  reset(): void {
    this.ctx.clearRect(0, 0, ATLAS_SIZE, ATLAS_SIZE);
    this.entries.clear();
    this.cursorX = 1;
    this.cursorY = 1;
    this.shelfHeight = 0;
    this.dirtyRects = [];
    this.fullUploadNeeded = true;
    this.generation++;
  }

  /** Consume pending dirty regions for GPU texture upload. */
  consumeUploads(): { full: boolean; rects: AtlasDirtyRect[] } {
    const full = this.fullUploadNeeded;
    const rects = this.dirtyRects;
    this.fullUploadNeeded = false;
    this.dirtyRects = [];
    return { full, rects };
  }

  private fontString(bold: boolean, italic: boolean): string {
    // Explicit "normal" style prevents Electron 45 Chromium from rejecting a leading-space font.
    const style = italic ? "italic" : "normal";
    const weight = bold ? this.config.fontWeightBold : this.config.fontWeight;
    const sizePx = Math.max(1, Math.round(this.config.fontSizeCss * this.config.dpr));
    return `${style} ${weight} ${sizePx}px ${this.config.fontFamily}`;
  }

  private measureMetrics(): CellMetrics {
    const dpr = Math.max(1, this.config.dpr);
    this.ctx.font = this.fontString(false, false);
    const m = this.ctx.measureText("W");
    const fontSizePx = this.config.fontSizeCss * dpr;
    // Match Loxel's pixel-grid patch: round (not floor) cell width to whole device pixels.
    const cellWidthPx = Math.max(1, Math.round(m.width));
    const ascent = m.fontBoundingBoxAscent || fontSizePx * 0.8;
    const descent = m.fontBoundingBoxDescent || fontSizePx * 0.2;
    const naturalHeight = Math.ceil(ascent + descent);
    const cellHeightPx = Math.max(Math.round(fontSizePx * this.config.lineHeight), naturalHeight);
    const baselinePx = Math.round((cellHeightPx + ascent - descent) / 2);
    return {
      cellWidthPx,
      cellHeightPx,
      cellWidthCss: cellWidthPx / dpr,
      cellHeightCss: cellHeightPx / dpr,
      baselinePx,
      dpr,
    };
  }

  /**
   * Look up or rasterize a glyph for `(chars, width, bold, italic)`.
   * Returns null for empty/whitespace cells (nothing to sample from atlas).
   */
  getOrRasterize(
    chars: string,
    cellSpan: number,
    bold: boolean,
    italic: boolean,
  ): GlyphEntry | null {
    if (!chars || chars === " ") return null;
    const span = cellSpan >= 2 ? 2 : 1;
    const styleBits = (bold ? 1 : 0) | (italic ? 2 : 0) | (span === 2 ? 4 : 0);
    const key = `${styleBits}:${chars}`;
    const cached = this.entries.get(key);
    if (cached) return cached;

    const pad = 1;
    const targetW = this.metrics.cellWidthPx * span;
    const targetH = this.metrics.cellHeightPx;
    const allocW = targetW + pad * 2;
    const allocH = targetH + pad * 2;

    // Shelf allocation; if full, reset atlas cleanly (keeps memory strictly capped at 16 MB).
    if (this.cursorX + allocW + 1 > ATLAS_SIZE) {
      this.cursorX = 1;
      this.cursorY += this.shelfHeight + 1;
      this.shelfHeight = 0;
    }
    if (this.cursorY + allocH + 1 > ATLAS_SIZE) {
      this.reset();
    }

    const x = this.cursorX;
    const y = this.cursorY;
    this.cursorX += allocW + 1;
    if (allocH > this.shelfHeight) this.shelfHeight = allocH;

    this.ctx.clearRect(x, y, allocW, allocH);
    const drawX = x + pad;
    const drawY = y + pad;

    const cp = chars.codePointAt(0) ?? 0;
    let isColor = false;
    let drawnCustom = false;

    if (span === 1 && chars.length === 1 && isCustomGlyphCodePoint(cp)) {
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.rect(drawX, drawY, targetW, targetH);
      this.ctx.clip();
      drawnCustom = drawCustomGlyph(this.ctx, cp, drawX, drawY, targetW, targetH, this.metrics.dpr);
      this.ctx.restore();
    }

    if (!drawnCustom) {
      isColor = isLikelyColorEmoji(chars);
      this.ctx.save();
      this.ctx.beginPath();
      this.ctx.rect(x, y, allocW, allocH);
      this.ctx.clip();
      this.ctx.font = this.fontString(bold, italic);
      this.ctx.textBaseline = "alphabetic";
      this.ctx.textAlign = "left";
      this.ctx.fillStyle = "#ffffff";
      if (isColor) {
        this.ctx.fillText(chars, drawX, drawY + this.metrics.baselinePx, targetW);
      } else {
        this.ctx.fillText(chars, drawX, drawY + this.metrics.baselinePx);
      }
      this.ctx.restore();
    }

    const entry: GlyphEntry = {
      x: drawX,
      y: drawY,
      w: targetW,
      h: targetH,
      offsetX: 0,
      offsetY: 0,
      isColor,
    };
    this.entries.set(key, entry);
    if (!this.fullUploadNeeded) {
      this.dirtyRects.push({ x, y, w: allocW, h: allocH });
    }
    return entry;
  }
}
