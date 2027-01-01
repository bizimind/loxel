/**
 * Terminal color resolution and minimum contrast enforcement for the GPU renderer.
 *
 * Implements Loxel's contrast rules directly as first-class code (replacing the build-time
 * `XTERM_WEBGL_CONTRAST_PATCHES` in vite.config.ts):
 * - Dark themes keep `minimumContrastRatio = 1` (bypass).
 * - Light themes enforce `minimumContrastRatio = 4.5`.
 * - Dim (SGR 2) text blends 50% over the resolved background first, then checks against
 *   `minimumContrastRatio * 1.4` so dim secondary text stays legible on light surfaces.
 * - When a color cannot reach the required ratio in its own direction, it flips all the way to
 *   pure white or pure black rather than stopping at a muddy mid-grey.
 */
import {
  COLOR_MODE_DEFAULT,
  COLOR_MODE_PALETTE,
  COLOR_MODE_RGB,
  STYLE_BOLD,
  STYLE_DIM,
  STYLE_INVERSE,
  STYLE_INVISIBLE,
  unpackColorMode,
  unpackColorValue,
} from "@/api/terminal-screen-protocol";

export interface GpuTerminalTheme {
  foreground: string;
  background: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground?: string;
  /** 16 ANSI colors: 0..7 normal, 8..15 bright. */
  ansi: readonly string[];
  minimumContrastRatio: number;
}

export interface ResolvedPalette {
  /** Packed RGBA8 little-endian (R in byte 0, G in byte 1, B in byte 2, A in byte 3). */
  fgRgba: number;
  bgRgba: number;
  cursorRgba: number;
  cursorAccentRgba: number;
  selectionBgRgba: number;
  selectionFgRgba: number | null;
  /** 256 ANSI + 6x6x6 cube + 24 grayscale entries as packed RGBA8 little-endian. */
  palette256: Uint32Array;
  minimumContrastRatio: number;
}

/** Parse `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(...)`, or `rgba(...)` into packed RGBA8 LE (`0xAABBGGRR`). */
export function parseCssColorRgba(color: string, fallback = 0xff000000): number {
  const s = color.trim();
  if (s.startsWith("#")) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16);
      const g = parseInt(hex[1]! + hex[1]!, 16);
      const b = parseInt(hex[2]! + hex[2]!, 16);
      return packRgba(r, g, b, 255);
    }
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      return packRgba(r, g, b, 255);
    }
    if (hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      const a = parseInt(hex.slice(6, 8), 16);
      return packRgba(r, g, b, a);
    }
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(s);
  if (m) {
    const r = Math.min(255, Math.max(0, Math.round(Number(m[1]))));
    const g = Math.min(255, Math.max(0, Math.round(Number(m[2]))));
    const b = Math.min(255, Math.max(0, Math.round(Number(m[3]))));
    const a = m[4] !== undefined ? Math.min(255, Math.max(0, Math.round(Number(m[4]) * 255))) : 255;
    return packRgba(r, g, b, a);
  }
  return fallback;
}

export function packRgba(r: number, g: number, b: number, a: number): number {
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((g & 0xff) << 8) | (r & 0xff)) >>> 0;
}

const DEFAULT_ANSI_16 = [
  "#000000",
  "#cd3131",
  "#0dbc79",
  "#e5e510",
  "#2472c8",
  "#bc3fbc",
  "#11a8cd",
  "#e5e5e5",
  "#666666",
  "#f14c4c",
  "#23d18b",
  "#f5f543",
  "#3b8eea",
  "#d670d6",
  "#29b8db",
  "#ffffff",
];

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];

export function buildResolvedPalette(theme: GpuTerminalTheme): ResolvedPalette {
  const palette256 = new Uint32Array(256);
  for (let i = 0; i < 16; i++) {
    palette256[i] = parseCssColorRgba(theme.ansi[i] ?? DEFAULT_ANSI_16[i]!);
  }
  // 216-color cube (16..231)
  let idx = 16;
  for (let r = 0; r < 6; r++) {
    for (let g = 0; g < 6; g++) {
      for (let b = 0; b < 6; b++) {
        palette256[idx++] = packRgba(CUBE_LEVELS[r]!, CUBE_LEVELS[g]!, CUBE_LEVELS[b]!, 255);
      }
    }
  }
  // 24 grayscale entries (232..255)
  for (let i = 0; i < 24; i++) {
    const v = 8 + i * 10;
    palette256[232 + i] = packRgba(v, v, v, 255);
  }

  return {
    fgRgba: parseCssColorRgba(theme.foreground, 0xffffffff),
    bgRgba: parseCssColorRgba(theme.background, 0xff1e1e1e),
    cursorRgba: parseCssColorRgba(theme.cursor, 0xffffffff),
    cursorAccentRgba: parseCssColorRgba(theme.cursorAccent, 0xff000000),
    selectionBgRgba: parseCssColorRgba(theme.selectionBackground, 0x66aa8844),
    selectionFgRgba: theme.selectionForeground
      ? parseCssColorRgba(theme.selectionForeground)
      : null,
    palette256,
    minimumContrastRatio: theme.minimumContrastRatio,
  };
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(rgba: number): number {
  const r = rgba & 0xff;
  const g = (rgba >>> 8) & 0xff;
  const b = (rgba >>> 16) & 0xff;
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(rgbaA: number, rgbaB: number): number {
  const l1 = relativeLuminance(rgbaA);
  const l2 = relativeLuminance(rgbaB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function blend50(fg: number, bg: number): number {
  const r = ((fg & 0xff) + (bg & 0xff)) >> 1;
  const g = (((fg >>> 8) & 0xff) + ((bg >>> 8) & 0xff)) >> 1;
  const b = (((fg >>> 16) & 0xff) + ((bg >>> 16) & 0xff)) >> 1;
  return packRgba(r, g, b, 255);
}

/**
 * Adjust `fg` luminance toward black or white until `contrastRatio(bg, result) >= targetRatio`.
 * Matches Loxel's contrast patch: if unreachable in its own direction, flips all the way to pure
 * white or pure black rather than stopping at a washed-out grey.
 */
export function ensureContrast(bgRgba: number, fgRgba: number, targetRatio: number): number {
  if (targetRatio <= 1) return fgRgba;
  if (contrastRatio(bgRgba, fgRgba) >= targetRatio) return fgRgba;

  const bgLum = relativeLuminance(bgRgba);
  const fgLum = relativeLuminance(fgRgba);
  const fgR = fgRgba & 0xff;
  const fgG = (fgRgba >>> 8) & 0xff;
  const fgB = (fgRgba >>> 16) & 0xff;

  const tryDirection = (toWhite: boolean): number | null => {
    const extreme = toWhite ? 0xffffffff : 0xff000000;
    if (contrastRatio(bgRgba, extreme) < targetRatio) return null;
    // Binary search blend factor t in [0, 1] toward extreme
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 8; i++) {
      const mid = (lo + hi) * 0.5;
      const tr = toWhite ? fgR + (255 - fgR) * mid : fgR * (1 - mid);
      const tg = toWhite ? fgG + (255 - fgG) * mid : fgG * (1 - mid);
      const tb = toWhite ? fgB + (255 - fgB) * mid : fgB * (1 - mid);
      const cand = packRgba(Math.round(tr), Math.round(tg), Math.round(tb), 255);
      if (contrastRatio(bgRgba, cand) >= targetRatio) hi = mid;
      else lo = mid;
    }
    const tr = toWhite ? fgR + (255 - fgR) * hi : fgR * (1 - hi);
    const tg = toWhite ? fgG + (255 - fgG) * hi : fgG * (1 - hi);
    const tb = toWhite ? fgB + (255 - fgB) * hi : fgB * (1 - hi);
    return packRgba(Math.round(tr), Math.round(tg), Math.round(tb), 255);
  };

  // Prefer the natural direction (darker on light bg, lighter on dark bg); if unreachable, flip
  // all the way to white or black so text stays crisp.
  const naturalToWhite = fgLum >= bgLum;
  const inDir = tryDirection(naturalToWhite);
  if (inDir !== null) return inDir;
  return naturalToWhite ? 0xff000000 : 0xffffffff;
}

function resolvePackedColor(packed: number, defaultRgba: number, palette: ResolvedPalette): number {
  const mode = unpackColorMode(packed);
  if (mode === COLOR_MODE_DEFAULT) return defaultRgba;
  const val = unpackColorValue(packed);
  if (mode === COLOR_MODE_PALETTE) {
    return palette.palette256[val & 0xff] ?? defaultRgba;
  }
  if (mode === COLOR_MODE_RGB) {
    const r = (val >>> 16) & 0xff;
    const g = (val >>> 8) & 0xff;
    const b = val & 0xff;
    return packRgba(r, g, b, 255);
  }
  return defaultRgba;
}

/** Resolve cell foreground and background RGBA8 LE values including bold/dim/inverse/contrast. */
export function resolveCellColors(
  fgPacked: number,
  bgPacked: number,
  flags: number,
  palette: ResolvedPalette,
): { fg: number; bg: number } {
  let fg = resolvePackedColor(fgPacked, palette.fgRgba, palette);
  let bg = resolvePackedColor(bgPacked, palette.bgRgba, palette);

  // Classic bold-as-bright for ANSI 0..7 palette foregrounds
  if (
    (flags & STYLE_BOLD) !== 0 &&
    unpackColorMode(fgPacked) === COLOR_MODE_PALETTE &&
    unpackColorValue(fgPacked) < 8
  ) {
    fg = palette.palette256[(unpackColorValue(fgPacked) + 8) & 0xff] ?? fg;
  }

  if ((flags & STYLE_INVERSE) !== 0) {
    const tmp = fg;
    fg = bg;
    bg = tmp;
  }

  const isDim = (flags & STYLE_DIM) !== 0;
  if (isDim) {
    if (palette.minimumContrastRatio > 1) {
      // Loxel light-theme dim contrast rule: blend 50% over bg, enforce 1.4x minimumContrastRatio
      const blended = blend50(fg, bg);
      fg = ensureContrast(bg, blended, palette.minimumContrastRatio * 1.4);
    } else {
      // Dark theme dim: 50% blend over background
      fg = blend50(fg, bg);
    }
  } else if (palette.minimumContrastRatio > 1) {
    fg = ensureContrast(bg, fg, palette.minimumContrastRatio);
  }

  if ((flags & STYLE_INVISIBLE) !== 0) {
    fg = bg;
  }

  return { fg, bg };
}

/** Alpha-composite `srcRgba` (with its alpha) over opaque `dstRgba`. */
export function alphaBlendRgba(dstRgba: number, srcRgba: number): number {
  const sa = (srcRgba >>> 24) & 0xff;
  if (sa === 255) return srcRgba;
  if (sa === 0) return dstRgba;
  const inv = 255 - sa;
  const r = (((srcRgba & 0xff) * sa + (dstRgba & 0xff) * inv) / 255) | 0;
  const g = ((((srcRgba >>> 8) & 0xff) * sa + ((dstRgba >>> 8) & 0xff) * inv) / 255) | 0;
  const b = ((((srcRgba >>> 16) & 0xff) * sa + ((dstRgba >>> 16) & 0xff) * inv) / 255) | 0;
  return packRgba(r, g, b, 255);
}
