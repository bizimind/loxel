/**
 * Bidirectional row transform for the GPU render worker.
 *
 * Uses the exact same UAX #9 + box-drawing-segment algorithm as `src/components/terminal/bidi-row.ts`,
 * operating directly on `ScreenRow` so the render worker stays decoupled from xterm's IBuffer API.
 */
import bidiFactory from "bidi-js";

import type { ScreenRow } from "@/api/terminal-screen-protocol";

const bidi = bidiFactory();

export interface GpuRowTransform {
  /** visualToLogical[visualCol] = logicalCol. */
  visualToLogical: Uint16Array;
  /** logicalToVisual[logicalCol] = visualCol (for cursor & selection mapping). */
  logicalToVisual: Uint16Array;
  /** Logical columns whose paired bracket character should be mirrored in RTL runs. */
  mirrored: ReadonlyMap<number, string>;
}

const MAX_CACHE = 512;
const rowCache = new Map<string, GpuRowTransform | null>();

function isBoxDrawing(cp: number): boolean {
  return cp >= 0x2500 && cp <= 0x257f;
}

function hasRtlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;
    if (cp > 0xffff) i++;
    // Hebrew (0590-05FF), Arabic (0600-06FF, 0750-077F, 08A0-08FF, FB50-FDFF, FE70-FEFF)
    if (
      (cp >= 0x0590 && cp <= 0x08ff) ||
      (cp >= 0xfb1d && cp <= 0xfdff) ||
      (cp >= 0xfe70 && cp <= 0xfeff)
    ) {
      return true;
    }
  }
  return false;
}

/** BMP neutral stand-in for non-BMP characters (e.g. emoji) so bidi-js UTF-16 offsets stay 1:1 with cells. */
const NON_BMP_STANDIN = "\u25cb";

/**
 * Compute visual-to-logical column mapping for `row`, or null if the row has no RTL text.
 * Splits at box-drawing characters (U+2500..U+257F) so table columns remain anchored.
 */
export function computeGpuRowTransform(row: ScreenRow, cols: number): GpuRowTransform | null {
  let rowText = "";
  let widthSig = "";
  for (let x = 0; x < cols; x++) {
    const w = row.widths[x]!;
    if (w === 0) continue;
    const ch = row.chars[x]!;
    const cp = ch ? (ch.codePointAt(0) ?? 0x20) : 0x20;
    rowText += cp > 0xffff ? NON_BMP_STANDIN : String.fromCharCode(cp);
    widthSig += w === 2 ? "2" : "1";
  }
  if (!hasRtlChar(rowText)) return null;

  const cacheKey = `${cols}:${widthSig}:${rowText}`;
  const cached = rowCache.get(cacheKey);
  if (cached !== undefined) return cached;

  const visualToLogical = new Uint16Array(cols);
  const logicalToVisual = new Uint16Array(cols);
  for (let i = 0; i < cols; i++) {
    visualToLogical[i] = i;
    logicalToVisual[i] = i;
  }
  const mirrored = new Map<number, string>();

  // Split row into segments separated by box-drawing characters
  let segStart = 0;
  const processSegment = (startCol: number, endCol: number) => {
    if (endCol <= startCol) return;
    // Build 1-UTF16-unit-per-cell string (keeping wide char + spacer paired)
    const segCols: number[] = [];
    let segStr = "";
    for (let x = startCol; x < endCol; x++) {
      if (row.widths[x] === 0) continue;
      segCols.push(x);
      const ch = row.chars[x]!;
      const cp = ch ? (ch.codePointAt(0) ?? 0x20) : 0x20;
      segStr += cp > 0xffff ? NON_BMP_STANDIN : String.fromCharCode(cp);
    }
    if (!hasRtlChar(segStr)) return;

    const embed = bidi.getEmbeddingLevels(segStr, "ltr");
    const flips = bidi.getReorderSegments(segStr, embed);
    const order = segCols.map((_, idx) => idx);
    for (const seg of flips) {
      let lo = seg[0] ?? 0;
      let hi = seg[1] ?? 0;
      while (lo < hi) {
        const tmp = order[lo]!;
        order[lo] = order[hi]!;
        order[hi] = tmp;
        lo++;
        hi--;
      }
    }

    const mirrorMap = bidi.getMirroredCharactersMap(segStr, embed.levels);
    for (const [charIdx, replacement] of mirrorMap) {
      const logicalCol = segCols[charIdx];
      if (logicalCol !== undefined) mirrored.set(logicalCol, replacement);
    }

    let vis = startCol;
    for (const idx of order) {
      const logCol = segCols[idx]!;
      const width = row.widths[logCol] ?? 1;
      if (vis < endCol) {
        visualToLogical[vis] = logCol;
        logicalToVisual[logCol] = vis;
        vis++;
      }
      if (width === 2 && logCol + 1 < endCol && vis < endCol) {
        visualToLogical[vis] = logCol + 1;
        logicalToVisual[logCol + 1] = vis;
        vis++;
      }
    }
  };

  for (let x = 0; x < cols; x++) {
    const ch = row.chars[x]!;
    const cp = ch ? (ch.codePointAt(0) ?? 0) : 0;
    if (isBoxDrawing(cp)) {
      processSegment(segStart, x);
      segStart = x + 1;
    }
  }
  processSegment(segStart, cols);

  const transform: GpuRowTransform = { visualToLogical, logicalToVisual, mirrored };
  if (rowCache.size >= MAX_CACHE) rowCache.clear();
  rowCache.set(cacheKey, transform);
  return transform;
}
