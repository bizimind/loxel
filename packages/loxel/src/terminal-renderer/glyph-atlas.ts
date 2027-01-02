/**
 * Every glyph the window's terminals show, rasterized once and shared by all of them. A glyph is
 * kept as a mask, how much of each pixel its text covers, and colored as it is drawn, so text takes
 * any color without being drawn again. The canvas draws text a little bolder or thinner by its color,
 * in a few steps (see `text-ink.ts`), so there is a mask for each step in use. Emoji keep their own
 * colors, on layers of their own.
 */
import { type CellMetrics, fontString, type TerminalFont } from "./terminal-look";
import { textInk } from "./text-ink";
import { drawCustomGlyph } from "./xterm/custom-glyphs";

export const LAYER_SIZE = 1024;
/** Layers of masks (a byte a pixel) and of colored glyphs (four): 56 MB with all in use. */
export const MAX_LAYERS = { mask: 24, color: 8 } as const;
export const BYTES_PER_PIXEL = { mask: 1, color: 4 } as const;
export type LayerKind = keyof typeof MAX_LAYERS;

/** Words of a glyph in `table`: place, size, offset and layer. */
export const GLYPH_WORDS = 4;
/** Set in a glyph's layer word when it is on a color layer. */
export const COLOR_GLYPH = 0x100;
/** The glyph that draws nothing. */
export const NO_GLYPH = 0;

/** `wide` only matters to the lines drawn across a character. */
export const STYLE = { bold: 1, italic: 2, strikethrough: 4, overline: 8, wide: 16 } as const;

/** Around a character on the scratch canvas, for what sticks out of its cell. */
const PADDING = 4;
/**
 * Coverage, of 255, below which a pixel is left empty: xterm.js drops those less than a twelfth of
 * the way from the background to the text, which keeps text crisp.
 */
const FAINT = Math.floor(255 / 12);

export interface GlyphUpload {
  kind: LayerKind;
  layer: number;
  x: number;
  y: number;
  width: number;
  height: number;
  data: Uint8Array<ArrayBuffer>;
}

interface Shelf {
  layer: number;
  y: number;
  height: number;
  x: number;
}

/** Places rectangles on layers, in shelves of about their height. */
class LayerPacker {
  private shelves: Shelf[] = [];
  /** Where the next shelf of the last layer starts. */
  private nextY = 0;
  layers = 0;

  constructor(private readonly maxLayers: number) {}

  /** Null when every layer is full. */
  place(width: number, height: number): { layer: number; x: number; y: number } | null {
    const shelfHeight = Math.min(LAYER_SIZE, Math.ceil(height / 4) * 4);
    let shelf = this.shelves.find(
      (open) => open.height === shelfHeight && open.x + width <= LAYER_SIZE,
    );
    if (!shelf) {
      if (this.layers === 0 || this.nextY + shelfHeight > LAYER_SIZE) {
        if (this.layers === this.maxLayers) return null;
        this.layers++;
        this.nextY = 0;
      }
      shelf = { layer: this.layers - 1, y: this.nextY, height: shelfHeight, x: 0 };
      this.nextY += shelfHeight;
      this.shelves = this.shelves.filter((open) => open.height !== shelfHeight);
      this.shelves.push(shelf);
    }
    const place = { layer: shelf.layer, x: shelf.x, y: shelf.y };
    shelf.x += width;
    return place;
  }
}

const FAST_CODES = 128;
/** The code after the last letter that has a place of its own in the atlas. */
export const LETTERS_END = FAST_CODES;
/** Bold and italic, times the most steps of ink. */
const FAST_STYLES = 32;

export class GlyphAtlas {
  private readonly ink = textInk();
  private readonly canvas = new OffscreenCanvas(64, 64);
  private readonly ctx: OffscreenCanvasRenderingContext2D;
  /** The outline of an underlined character, before it is cut out of its line. */
  private readonly outline = new OffscreenCanvas(64, 64);
  /** Printable ASCII without lines, by style, step and code. */
  private readonly fast = new Int32Array(FAST_CODES * FAST_STYLES).fill(-1);
  private readonly byCode = new Map<number, number>();
  private readonly byText = new Map<string, number>();
  private readonly packers = {
    mask: new LayerPacker(MAX_LAYERS.mask),
    color: new LayerPacker(MAX_LAYERS.color),
  };
  /** `GLYPH_WORDS` for each glyph. */
  table = new Uint32Array(1024 * GLYPH_WORDS);
  private count = 1;
  /** Glyphs of the table a backend does not have yet, from here on. */
  private uploads: GlyphUpload[] = [];
  /** Set when the layers ran out: the atlas has to start over. */
  isFull = false;

  constructor(
    readonly font: TerminalFont,
    readonly devicePixelRatio: number,
    readonly metrics: CellMetrics,
  ) {
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("Could not create a canvas to draw glyphs on");
    this.ctx = ctx;
  }

  get glyphCount(): number {
    return this.count;
  }

  layersOf(kind: LayerKind): number {
    return this.packers[kind].layers;
  }

  /** The glyphs rasterized since the last call. */
  takeUploads(): GlyphUpload[] {
    if (this.uploads.length === 0) return this.uploads;
    const taken = this.uploads;
    this.uploads = [];
    return taken;
  }

  /** The glyph of a single character for text of `color`. `style` is of {@link STYLE}. */
  glyph(code: number, style: number, color: number): number {
    const step = this.ink.of(color);
    if (code < FAST_CODES && style < 4) {
      const slot = ((style << 3) | step) * FAST_CODES + code;
      const known = this.fast[slot]!;
      return known >= 0
        ? known
        : (this.fast[slot] = this.draw(String.fromCodePoint(code), style, step));
    }
    const key = (code * 32 + style) * 8 + step;
    let glyph = this.byCode.get(key);
    if (glyph === undefined) {
      glyph = this.draw(String.fromCodePoint(code), style, step);
      this.byCode.set(key, glyph);
    }
    return glyph;
  }

  /**
   * The glyphs of the letters below `LETTERS_END` in a style without lines and a color, by code; -1
   * for one not rasterized yet, which {@link glyph} does.
   */
  letters(style: number, color: number): Int32Array {
    const from = ((style << 3) | this.ink.of(color)) * FAST_CODES;
    return this.fast.subarray(from, from + FAST_CODES);
  }

  /** The glyph of a cell that holds several code points. */
  textGlyph(text: string, style: number, color: number): number {
    const step = this.ink.of(color);
    const key = `${style}:${step}:${text}`;
    let glyph = this.byText.get(key);
    if (glyph === undefined) {
      glyph = this.draw(text, style, step);
      this.byText.set(key, glyph);
    }
    return glyph;
  }

  /**
   * The underline of a cell, with a gap where the text's descenders cross it. `underline` is the
   * style: 1 single, 2 double, 3 curly, 4 dotted, 5 dashed. `offset` is where the cell starts in
   * the pattern of a dotted line. `background` is the color behind it.
   */
  underlineGlyph(
    text: string,
    style: number,
    columns: number,
    underline: number,
    offset: number,
    background: number,
  ): number {
    const gap = this.ink.of(background);
    const key = `u${underline}:${offset}:${columns}:${style & 3}:${gap}:${text}`;
    let glyph = this.byText.get(key);
    if (glyph === undefined) {
      glyph = this.drawUnderline(text, style, columns, underline, offset, gap);
      this.byText.set(key, glyph);
    }
    return glyph;
  }

  /**
   * Rasterize the glyphs most terminals show, a few at each step, so that the first screen of one
   * does not wait for hundreds: printable ASCII in every ink, the lightest first, then in bold and in italics.
   */
  *warmUp(): Generator<void> {
    yield* this.ink.warmUp();
    for (const style of [0, STYLE.bold, STYLE.italic]) {
      for (const grey of this.ink.greys.toReversed()) {
        const color = grey * 0x010101;
        for (let code = 0x21; code < 0x7f; code++) {
          this.glyph(code, style, color);
          if (code % 8 === 0) yield;
        }
      }
    }
  }

  private setFont(style: number): void {
    const weight = style & STYLE.bold ? this.font.weightBold : this.font.weight;
    const slant = style & STYLE.italic ? "italic" : "normal";
    this.ctx.font = fontString(this.font, this.font.size * this.devicePixelRatio, slant, weight);
    // Chromium's fonts line up with Powerline shapes on this one.
    this.ctx.textBaseline = "ideographic";
  }

  /** Clear the scratch canvas, at least wide enough for `characters`. */
  private prepare(characters: number): { width: number; height: number } {
    const { cellWidth, cellHeight } = this.metrics;
    const width = Math.min(LAYER_SIZE, cellWidth * Math.max(characters, 2) + PADDING * 2);
    const height = Math.min(LAYER_SIZE, cellHeight + PADDING * 2);
    if (this.canvas.width < width || this.canvas.height < height) {
      this.canvas.width = Math.max(this.canvas.width, width);
      this.canvas.height = Math.max(this.canvas.height, height);
    } else this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    return { width, height };
  }

  private lineWidth(share: number): number {
    return Math.max(1, Math.floor((this.font.size * this.devicePixelRatio) / share));
  }

  private draw(text: string, style: number, step: number): number {
    const { ctx } = this;
    const { cellWidth, cellHeight, charHeight, charTop } = this.metrics;
    const { width, height } = this.prepare(text.length);
    const code = text.length === 1 ? text.charCodeAt(0) : 0;
    // The solid Powerline separators fill their cell from its very edge.
    const isEdged = code >= 0xe0b0 && code <= 0xe0b7;
    const inset = isEdged ? 0 : PADDING;
    const grey = this.ink.greys[step]!;
    const ink = `rgb(${grey},${grey},${grey})`;
    ctx.save();
    ctx.fillStyle = ink;
    const isCustom = drawCustomGlyph(
      ctx,
      text,
      inset,
      inset,
      cellWidth,
      cellHeight,
      this.font.size,
      this.devicePixelRatio,
    );
    ctx.restore();
    ctx.fillStyle = ink;
    ctx.strokeStyle = ink;
    if (!isCustom) {
      this.setFont(style);
      ctx.fillText(text, PADDING, PADDING + charHeight);
      if (text === "_") this.liftUnderscore(width, height);
    }
    const across = style & STYLE.wide ? cellWidth * 2 : cellWidth;
    if (style & STYLE.overline) {
      const line = this.lineWidth(15);
      strokeAcross(ctx, line, PADDING + (line % 2 ? 0.5 : 0), across);
    }
    if (style & STYLE.strikethrough) {
      strokeAcross(ctx, this.lineWidth(10), PADDING + Math.floor(charHeight / 2) - 0.5, across);
    }
    const area = isEdged ? { width: cellWidth, height: cellHeight } : { width, height };
    // Shapes are placed in the whole cell, text in the font's part of it.
    const top = isCustom ? 0 : charTop;
    const isPowerline = code >= 0xe0a4 && code <= 0xe0d6;
    return this.keep(area.width, area.height, -inset, top - inset, grey, !isPowerline);
  }

  /** Move an underscore that falls below its cell up, so that the last row shows it too. */
  private liftUnderscore(width: number, height: number): void {
    const { cellWidth, cellHeight, charHeight } = this.metrics;
    for (let lift = 1; lift <= 5; lift++) {
      const inside = this.ctx.getImageData(PADDING, PADDING, cellWidth, cellHeight).data;
      if (inside.some((value, index) => index % 4 === 3 && value > 0)) return;
      this.ctx.clearRect(0, 0, width, height);
      this.ctx.fillText("_", PADDING, PADDING + charHeight - lift);
    }
  }

  private drawUnderline(
    text: string,
    style: number,
    columns: number,
    underline: number,
    offset: number,
    gap: number,
  ): number {
    const { ctx } = this;
    const { cellWidth, charHeight, charTop } = this.metrics;
    const { width, height } = this.prepare(Math.max(columns, text.length));
    const line = this.lineWidth(15);
    const crisp = line % 2 ? 0.5 : 0;
    const top = Math.ceil(PADDING + charHeight) - crisp;
    ctx.save();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = line;
    ctx.beginPath();
    let start = offset;
    for (let column = 0; column < columns; column++) {
      ctx.save();
      const left = PADDING + column * cellWidth;
      strokeUnderline(ctx, { left, top, cellWidth, line, underline, offset: start, charHeight });
      ctx.restore();
      start = (cellWidth - (line * 2 - start)) % (line * 2);
    }
    ctx.restore();
    if (underline === 3) keepBetween(ctx, top, top + line * 2);
    if (this.font.size >= 12 && text !== " " && text !== "") {
      this.cutDescenders(text, style, columns, top, line, gap);
    }
    return this.keep(width, height, -PADDING, charTop - PADDING, 255, true);
  }

  /** Clear the underline around the parts of the text that cross it, as wide as ink `gap` draws. */
  private cutDescenders(
    text: string,
    style: number,
    columns: number,
    top: number,
    line: number,
    gap: number,
  ): void {
    const { ctx } = this;
    this.setFont(style);
    ctx.save();
    ctx.textBaseline = "alphabetic";
    const { actualBoundingBoxDescent } = ctx.measureText(text);
    ctx.restore();
    if (actualBoundingBoxDescent <= 0) return;
    const { outline } = this;
    // Setting a size also clears it, and its state.
    outline.width = this.canvas.width;
    outline.height = this.canvas.height;
    // In memory, as the other canvas is: reading one that is on the GPU takes milliseconds.
    const cut = outline.getContext("2d", { willReadFrequently: true })!;
    cut.font = ctx.font;
    cut.textBaseline = ctx.textBaseline;
    cut.lineWidth = this.devicePixelRatio * 3;
    const grey = this.ink.greys[gap]!;
    cut.strokeStyle = `rgb(${grey},${grey},${grey})`;
    cut.beginPath();
    cut.rect(PADDING, 0, this.metrics.cellWidth * columns, outline.height);
    cut.clip();
    cut.strokeText(text, PADDING, PADDING + this.metrics.charHeight);
    keepBetween(cut, top - Math.ceil(line / 2), top + line * 2);
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    ctx.drawImage(outline, 0, 0);
    ctx.restore();
  }

  /**
   * Take the glyph on the scratch canvas, drawn in `grey`, into the atlas. Its cell's top left
   * corner is at `-offsetX`, `-offsetY` there. `dropsFaint` leaves out its faintest edges.
   */
  private keep(
    width: number,
    height: number,
    offsetX: number,
    offsetY: number,
    grey: number,
    dropsFaint: boolean,
  ): number {
    const { data } = this.ctx.getImageData(0, 0, width, height);
    let [left, right, top, bottom] = [width, -1, height, -1];
    const isColored = hasColor(data, grey);
    const least = dropsFaint && !isColored ? FAINT : 1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = (y * width + x) * 4;
        if (data[at + 3]! < least) continue;
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        bottom = y;
      }
    }
    if (right < 0) return NO_GLYPH;
    const kind: LayerKind = isColored ? "color" : "mask";
    const size = { width: right - left + 1, height: bottom - top + 1 };
    const place = this.packers[kind].place(size.width, size.height);
    if (!place) {
      this.isFull = true;
      return NO_GLYPH;
    }
    const bytes = BYTES_PER_PIXEL[kind];
    const pixels = new Uint8Array(size.width * size.height * bytes);
    for (let y = 0; y < size.height; y++) {
      for (let x = 0; x < size.width; x++) {
        const from = ((top + y) * width + left + x) * 4;
        const to = (y * size.width + x) * bytes;
        const alpha = data[from + 3]!;
        if (kind === "mask") {
          pixels[to] = alpha < least ? 0 : alpha;
          continue;
        }
        // Premultiplied, as it is blended.
        for (let channel = 0; channel < 3; channel++) {
          pixels[to + channel] = Math.round((data[from + channel]! * alpha) / 255);
        }
        pixels[to + 3] = alpha;
      }
    }
    this.uploads.push({ kind, ...place, ...size, data: pixels });
    return this.addToTable(place, size, offsetX + left, offsetY + top, kind);
  }

  private addToTable(
    place: { layer: number; x: number; y: number },
    size: { width: number; height: number },
    offsetX: number,
    offsetY: number,
    kind: LayerKind,
  ): number {
    const glyph = this.count++;
    const at = glyph * GLYPH_WORDS;
    if (at + GLYPH_WORDS > this.table.length) {
      const grown = new Uint32Array(this.table.length * 2);
      grown.set(this.table);
      this.table = grown;
    }
    this.table[at] = place.x | (place.y << 16);
    this.table[at + 1] = size.width | (size.height << 16);
    // Offsets can be negative: they are kept 32768 higher.
    this.table[at + 2] = ((offsetX + 0x8000) | ((offsetY + 0x8000) << 16)) >>> 0;
    this.table[at + 3] = place.layer | (kind === "color" ? COLOR_GLYPH : 0);
    return glyph;
  }

  /** Bytes the backends keep for the layers in use. */
  get bytes(): number {
    const pixels = LAYER_SIZE * LAYER_SIZE;
    return (
      pixels * (this.layersOf("mask") * BYTES_PER_PIXEL.mask) +
      pixels * (this.layersOf("color") * BYTES_PER_PIXEL.color)
    );
  }
}

/**
 * Clear what is above `top` and below `bottom`, a pixel that is partly outside in part. A clip would
 * not do: it has no soft edges on a canvas in a worker.
 */
function keepBetween(ctx: OffscreenCanvasRenderingContext2D, top: number, bottom: number): void {
  const { width, height } = ctx.canvas;
  ctx.save();
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, top);
  ctx.fillRect(0, bottom, width, height - bottom);
  ctx.restore();
}

/** Whether a picture of text drawn in `grey` has other colors, as an emoji's does. */
function hasColor(data: Uint8ClampedArray, grey: number): boolean {
  for (let at = 0; at < data.length; at += 4) {
    // Edges come back a little off the grey.
    if (data[at + 3]! <= 128) continue;
    for (let channel = 0; channel < 3; channel++) {
      if (Math.abs(data[at + channel]! - grey) > 8) return true;
    }
  }
  return false;
}

function strokeAcross(
  ctx: OffscreenCanvasRenderingContext2D,
  line: number,
  y: number,
  width: number,
): void {
  ctx.lineWidth = line;
  ctx.beginPath();
  ctx.moveTo(PADDING, y);
  ctx.lineTo(PADDING + width, y);
  ctx.stroke();
}

interface UnderlineCell {
  left: number;
  top: number;
  cellWidth: number;
  line: number;
  underline: number;
  offset: number;
  charHeight: number;
}

/** One cell's part of an underline, drawn as xterm.js draws it. */
function strokeUnderline(ctx: OffscreenCanvasRenderingContext2D, cell: UnderlineCell): void {
  const { left, top, cellWidth, line, underline, offset, charHeight } = cell;
  const right = left + cellWidth;
  const bottom = top + line * 2;
  const across = (y: number) => {
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
  };
  switch (underline) {
    case 2:
      across(top);
      across(bottom);
      break;
    case 3: {
      const middle = top + line;
      const crisp = line % 2 ? 0.5 : 0;
      const low = line <= 1 ? bottom : Math.ceil(PADDING + charHeight - line / 2) - crisp;
      const high = line <= 1 ? top : Math.ceil(PADDING + charHeight + line / 2) - crisp;
      const clip = new Path2D();
      // Above and below, `keepBetween` cuts it.
      clip.rect(left, 0, cellWidth, ctx.canvas.height);
      ctx.clip(clip);
      // From half a cell before to half a cell after, so that neighbours' curves join.
      const half = cellWidth / 2;
      ctx.moveTo(left - half, middle);
      ctx.bezierCurveTo(left - half, high, left, high, left, middle);
      ctx.bezierCurveTo(left, low, left + half, low, left + half, middle);
      ctx.bezierCurveTo(left + half, high, right, high, right, middle);
      ctx.bezierCurveTo(right, low, right + half, low, right + half, middle);
      break;
    }
    case 4: {
      const isGapFirst = offset >= line;
      let skip = 0;
      if (offset > 0) skip = isGapFirst ? line * 2 - offset : line - offset;
      ctx.setLineDash([line, line]);
      if (isGapFirst || skip === 0) {
        ctx.moveTo(left + skip, top);
        ctx.lineTo(right, top);
      } else {
        ctx.moveTo(left, top);
        ctx.lineTo(left + skip, top);
        ctx.moveTo(left + skip + line, top);
        ctx.lineTo(right, top);
      }
      break;
    }
    case 5: {
      const dash = Math.floor(0.6 * cellWidth);
      const gap = Math.floor(0.3 * cellWidth);
      ctx.setLineDash([dash, gap, cellWidth - dash - gap]);
      across(top);
      break;
    }
    default:
      across(top);
  }
  ctx.stroke();
}
