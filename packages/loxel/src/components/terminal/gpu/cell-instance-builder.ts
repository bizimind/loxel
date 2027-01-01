/**
 * Builds the flat 32-byte-per-cell GPU instance buffer (`Uint32Array`, 8 words/instance) for one
 * terminal viewport, handling:
 * - Viewport scroll offset over cached scrollback pages + live `ScreenGridState`
 * - Contrast-enforced palette resolution (`color-contrast.ts`)
 * - Bidirectional row transforms (`bidi-transform.ts`) when `bidiText` is enabled
 * - Selection highlights (normal & block selection across scrollback + viewport)
 * - Search match highlights (active match + all matches)
 * - Hovered link underline
 * - Cursor rendering (block, bar, underline, unfocused hollow outline, blink)
 * - IME preedit overlay drawn right at the cursor position
 */
import {
  MODE_REVERSE_VIDEO,
  STYLE_BOLD,
  STYLE_ITALIC,
  STYLE_OVERLINE,
  STYLE_STRIKETHROUGH,
  STYLE_UNDERLINE,
  STYLE_UNDERLINE_STYLE_MASK,
  STYLE_UNDERLINE_STYLE_SHIFT,
  type ScreenGridState,
  type ScreenRow,
  type StyleTable,
} from "@/api/terminal-screen-protocol";

import { computeGpuRowTransform } from "./bidi-transform";
import {
  type ResolvedPalette,
  alphaBlendRgba,
  packRgba,
  resolveCellColors,
} from "./color-contrast";
import type { GlyphAtlas } from "./glyph-atlas";

export const INSTANCE_WORDS = 8;
export const INSTANCE_BYTES = INSTANCE_WORDS * 4; // 32 bytes

export const INST_FLAG_HAS_GLYPH = 1 << 0;
export const INST_FLAG_COLOR_EMOJI = 1 << 1;
export const INST_FLAG_UNDERLINE = 1 << 2;
export const INST_FLAG_CURLY_UNDERLINE = 1 << 3;
export const INST_FLAG_STRIKETHROUGH = 1 << 4;
export const INST_FLAG_OVERLINE = 1 << 5;
export const INST_FLAG_CURSOR_BLOCK = 1 << 6;
export const INST_FLAG_CURSOR_BAR = 1 << 7;
export const INST_FLAG_CURSOR_UNDERLINE = 1 << 8;
export const INST_FLAG_CURSOR_HOLLOW = 1 << 9;

export interface SelectionRange {
  /** Absolute line index (0 = top of scrollback, scrollbackLength = top of live screen). */
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
  block: boolean;
}

export interface SearchHighlight {
  line: number;
  col: number;
  length: number;
  active: boolean;
}

export interface HoveredLinkRange {
  /** Viewport row index (0..rows-1). */
  row: number;
  startCol: number;
  endCol: number;
}

export interface BuildInstancesOptions {
  grid: ScreenGridState;
  palette: ResolvedPalette;
  atlas: GlyphAtlas;
  /** How many lines scrolled up above live bottom (0 = live bottom). */
  viewportOffsetLines: number;
  /** Optional lookup for scrollback rows when `viewportOffsetLines > 0`. */
  getScrollbackRow?: (absLine: number) => { row: ScreenRow; styles: StyleTable } | null;
  bidiText: boolean;
  focused: boolean;
  cursorBlinkOn: boolean;
  selection: SelectionRange | null;
  searchHighlights: readonly SearchHighlight[];
  hoveredLink: HoveredLinkRange | null;
  imePreedit: string;
  /** Optional predictive local echo overlay rendered in normal terminal cell colors (no IME chrome). */
  predictiveEcho?: { x: number; y: number; chars: string } | null;
  /** Reusable output buffer (grown automatically if needed). */
  outBuffer: Uint32Array;
}

const MATCH_BG_RGBA = packRgba(234, 179, 8, 110);
const ACTIVE_MATCH_BG_RGBA = packRgba(249, 115, 22, 185);
const PREEDIT_BG_RGBA = packRgba(59, 130, 246, 220);
const PREEDIT_FG_RGBA = packRgba(255, 255, 255, 255);

function isSelected(sel: SelectionRange | null, absLine: number, col: number): boolean {
  if (!sel) return false;
  let { startLine, startCol, endLine, endCol } = sel;
  if (startLine > endLine || (startLine === endLine && startCol > endCol)) {
    [startLine, endLine] = [endLine, startLine];
    [startCol, endCol] = [endCol, startCol];
  }
  if (absLine < startLine || absLine > endLine) return false;
  if (sel.block) {
    const lo = Math.min(startCol, endCol);
    const hi = Math.max(startCol, endCol);
    return col >= lo && col <= hi;
  }
  if (startLine === endLine) return col >= startCol && col <= endCol;
  if (absLine === startLine) return col >= startCol;
  if (absLine === endLine) return col <= endCol;
  return true;
}

export function buildCellInstances(opts: BuildInstancesOptions): {
  buffer: Uint32Array;
  instanceCount: number;
} {
  const startGen = opts.atlas.generation;
  const first = buildCellInstancesPass(opts);
  // If the shelf atlas filled and reset mid-frame, rebuild once so no earlier cell uses stale UVs.
  if (opts.atlas.generation !== startGen) {
    return buildCellInstancesPass({ ...opts, outBuffer: first.buffer });
  }
  return first;
}

function buildCellInstancesPass(opts: BuildInstancesOptions): {
  buffer: Uint32Array;
  instanceCount: number;
} {
  const { grid, palette, atlas } = opts;
  const { cols, rows } = grid;
  const preeditLen =
    (opts.imePreedit ? opts.imePreedit.length : 0) +
    (opts.predictiveEcho ? opts.predictiveEcho.chars.length : 0);
  const maxCells = cols * rows + Math.max(64, preeditLen + 8);
  let out = opts.outBuffer;
  if (out.length < maxCells * INSTANCE_WORDS) {
    out = new Uint32Array(maxCells * INSTANCE_WORDS);
  }
  const reverseScreen = (grid.modes & MODE_REVERSE_VIDEO) !== 0;

  // Group search highlights by absolute line for O(1) per-row lookup
  let highlightsByLine: Map<number, SearchHighlight[]> | null = null;
  if (opts.searchHighlights.length > 0) {
    highlightsByLine = new Map();
    for (const h of opts.searchHighlights) {
      let list = highlightsByLine.get(h.line);
      if (!list) {
        list = [];
        highlightsByLine.set(h.line, list);
      }
      list.push(h);
    }
  }

  const liveTopAbs = grid.scrollbackLength;
  const viewTopAbs = Math.max(0, liveTopAbs - opts.viewportOffsetLines);
  const showCursor =
    opts.viewportOffsetLines === 0 &&
    grid.cursorVisible &&
    (!grid.cursorBlink || opts.cursorBlinkOn || !opts.focused);

  // Per-call resolved style color cache for live grid styles
  const resolvedFgCache = new Uint32Array(grid.styles.entries.length);
  const resolvedBgCache = new Uint32Array(grid.styles.entries.length);
  const resolvedValid = new Uint8Array(grid.styles.entries.length);

  let count = 0;

  for (let y = 0; y < rows; y++) {
    const absLine = viewTopAbs + y;
    let row: ScreenRow | null = null;
    let styles: StyleTable = grid.styles;
    let useLiveCache = false;

    if (absLine >= liveTopAbs) {
      const liveY = absLine - liveTopAbs;
      row = grid.lines[liveY] ?? null;
      styles = grid.styles;
      useLiveCache = true;
    } else if (opts.getScrollbackRow) {
      const sb = opts.getScrollbackRow(absLine);
      if (sb) {
        row = sb.row;
        styles = sb.styles;
      }
    }

    if (!row) continue;

    const transform = opts.bidiText ? computeGpuRowTransform(row, cols) : null;
    const lineHighlights = highlightsByLine?.get(absLine) ?? null;
    const linkOnRow = opts.hoveredLink && opts.hoveredLink.row === y ? opts.hoveredLink : null;

    const cursorVisualCol =
      showCursor && absLine === liveTopAbs + grid.cursorY
        ? transform
          ? (transform.logicalToVisual[grid.cursorX] ?? grid.cursorX)
          : grid.cursorX
        : -1;

    for (let visX = 0; visX < cols; visX++) {
      const logX = transform ? (transform.visualToLogical[visX] ?? visX) : visX;
      const cellWidth = row.widths[logX] ?? 1;
      if (cellWidth === 0) continue; // Spacer cell covered by preceding wide char

      const styleId = row.styles[logX] ?? 0;
      const styleEntry = styles.get(styleId);
      let fg: number;
      let bg: number;
      if (useLiveCache && styleId < resolvedValid.length) {
        if (!resolvedValid[styleId]) {
          const c = resolveCellColors(styleEntry.fg, styleEntry.bg, styleEntry.flags, palette);
          resolvedFgCache[styleId] = c.fg;
          resolvedBgCache[styleId] = c.bg;
          resolvedValid[styleId] = 1;
        }
        fg = resolvedFgCache[styleId]!;
        bg = resolvedBgCache[styleId]!;
      } else {
        const c = resolveCellColors(styleEntry.fg, styleEntry.bg, styleEntry.flags, palette);
        fg = c.fg;
        bg = c.bg;
      }

      if (reverseScreen) {
        const tmp = fg;
        fg = bg;
        bg = tmp;
      }

      // Selection highlight (resolved against logical column so bidi selections stay accurate)
      if (isSelected(opts.selection, absLine, logX)) {
        bg = alphaBlendRgba(bg, palette.selectionBgRgba);
        if (palette.selectionFgRgba !== null) fg = palette.selectionFgRgba;
      }

      // Search match highlight
      if (lineHighlights) {
        for (const h of lineHighlights) {
          if (logX >= h.col && logX < h.col + h.length) {
            bg = alphaBlendRgba(bg, h.active ? ACTIVE_MATCH_BG_RGBA : MATCH_BG_RGBA);
            break;
          }
        }
      }

      let chars = row.chars[logX] ?? "";
      if (transform?.mirrored.has(logX)) {
        chars = transform.mirrored.get(logX)!;
      }

      const span = cellWidth >= 2 && visX + 1 < cols ? 2 : 1;
      const bold = (styleEntry.flags & STYLE_BOLD) !== 0;
      const italic = (styleEntry.flags & STYLE_ITALIC) !== 0;
      const glyph = atlas.getOrRasterize(chars, span, bold, italic);

      let instFlags = 0;
      if (glyph) {
        instFlags |= INST_FLAG_HAS_GLYPH;
        if (glyph.isColor) instFlags |= INST_FLAG_COLOR_EMOJI;
      }
      if ((styleEntry.flags & STYLE_UNDERLINE) !== 0) {
        const ulStyle =
          (styleEntry.flags & STYLE_UNDERLINE_STYLE_MASK) >> STYLE_UNDERLINE_STYLE_SHIFT;
        const ulFlag = ulStyle === 3 ? INST_FLAG_CURLY_UNDERLINE : INST_FLAG_UNDERLINE;
        instFlags |= ulFlag;
      }
      if ((styleEntry.flags & STYLE_STRIKETHROUGH) !== 0) instFlags |= INST_FLAG_STRIKETHROUGH;
      if ((styleEntry.flags & STYLE_OVERLINE) !== 0) instFlags |= INST_FLAG_OVERLINE;
      if (linkOnRow && logX >= linkOnRow.startCol && logX <= linkOnRow.endCol) {
        instFlags |= INST_FLAG_UNDERLINE;
      }

      if (visX === cursorVisualCol) {
        if (!opts.focused) {
          instFlags |= INST_FLAG_CURSOR_HOLLOW;
        } else if (grid.cursorStyle === "bar") {
          instFlags |= INST_FLAG_CURSOR_BAR;
        } else if (grid.cursorStyle === "underline") {
          instFlags |= INST_FLAG_CURSOR_UNDERLINE;
        } else {
          instFlags |= INST_FLAG_CURSOR_BLOCK;
        }
      }

      // Skip totally empty default-background cells with no decorations or cursor to cut GPU work
      if (instFlags === 0 && bg === palette.bgRgba) {
        continue;
      }

      const base = count * INSTANCE_WORDS;
      out[base + 0] = (visX & 0xffff) | ((y & 0xffff) << 16);
      out[base + 1] = bg;
      out[base + 2] = fg;
      out[base + 3] = glyph ? (glyph.x & 0xffff) | ((glyph.y & 0xffff) << 16) : 0;
      out[base + 4] = glyph ? (glyph.w & 0xffff) | ((glyph.h & 0xffff) << 16) : 0;
      out[base + 5] = (span & 0xffff) | ((instFlags & 0xffff) << 16);
      out[base + 6] = palette.cursorRgba;
      out[base + 7] = palette.cursorAccentRgba;
      count++;
    }
  }

  // Predictive local echo overlay (rendered with normal terminal cell colors, never IME preedit chrome)
  if (opts.predictiveEcho && !opts.imePreedit && opts.viewportOffsetLines === 0) {
    let px = opts.predictiveEcho.x;
    const py = opts.predictiveEcho.y;
    if (py >= 0 && py < rows) {
      const row = grid.lines[py]!;
      for (const ch of opts.predictiveEcho.chars) {
        if (px < 0 || px >= cols) break;
        const st = grid.styles.get(row.styles[px] ?? 0);
        const isBold = (st.flags & STYLE_BOLD) !== 0;
        const isItalic = (st.flags & STYLE_ITALIC) !== 0;
        const resolved = resolveCellColors(st.fg, st.bg, st.flags, palette);
        const fgRgba = reverseScreen ? resolved.bg : resolved.fg;
        const bgRgba = reverseScreen ? resolved.fg : resolved.bg;
        const glyph = atlas.getOrRasterize(ch, 1, isBold, isItalic);
        const base = count * INSTANCE_WORDS;
        let instFlags = 0;
        if (glyph) {
          instFlags |= INST_FLAG_HAS_GLYPH;
          if (glyph.isColor) instFlags |= INST_FLAG_COLOR_EMOJI;
        }
        out[base + 0] = (px & 0xffff) | ((py & 0xffff) << 16);
        out[base + 1] = bgRgba;
        out[base + 2] = fgRgba;
        out[base + 3] = glyph ? (glyph.x & 0xffff) | ((glyph.y & 0xffff) << 16) : 0;
        out[base + 4] = glyph ? (glyph.w & 0xffff) | ((glyph.h & 0xffff) << 16) : 0;
        out[base + 5] = (1 & 0xffff) | ((instFlags & 0xffff) << 16);
        out[base + 6] = palette.cursorRgba;
        out[base + 7] = palette.cursorAccentRgba;
        count++;
        px += 1;
      }
    }
  }

  // IME preedit overlay drawn right at the live cursor position
  if (opts.imePreedit && opts.viewportOffsetLines === 0) {
    let px = grid.cursorX;
    const py = grid.cursorY;
    for (const ch of opts.imePreedit) {
      if (px >= cols) break;
      const cp = ch.codePointAt(0) ?? 0;
      const span = cp > 0x2e80 && px + 1 < cols ? 2 : 1;
      const glyph = atlas.getOrRasterize(ch, span, false, false);
      const base = count * INSTANCE_WORDS;
      let instFlags = INST_FLAG_UNDERLINE;
      if (glyph) {
        instFlags |= INST_FLAG_HAS_GLYPH;
        if (glyph.isColor) instFlags |= INST_FLAG_COLOR_EMOJI;
      }
      out[base + 0] = (px & 0xffff) | ((py & 0xffff) << 16);
      out[base + 1] = PREEDIT_BG_RGBA;
      out[base + 2] = PREEDIT_FG_RGBA;
      out[base + 3] = glyph ? (glyph.x & 0xffff) | ((glyph.y & 0xffff) << 16) : 0;
      out[base + 4] = glyph ? (glyph.w & 0xffff) | ((glyph.h & 0xffff) << 16) : 0;
      out[base + 5] = (span & 0xffff) | ((instFlags & 0xffff) << 16);
      out[base + 6] = palette.cursorRgba;
      out[base + 7] = palette.cursorAccentRgba;
      count++;
      px += span;
    }
  }

  return { buffer: out, instanceCount: count };
}
