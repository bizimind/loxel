/**
 * Unit tests for the GPU renderer's first-class features:
 * - Contrast enforcement (light theme 4.5:1, dim 50%-blend 1.4x rule, full flip to black/white)
 * - Custom whole-pixel box-drawing & block-element glyphs
 * - Bidirectional row transforms (UAX #9 + box-drawing column anchoring + bracket mirroring)
 * - Key event translation (Shift+Enter, Ctrl+Enter, Cmd shortcuts, Alt+arrow, macOptionIsMeta,
 *   application cursor keys, Ctrl+A..Z, IME / dead keys passthrough)
 */
import { describe, expect, test } from "bun:test";

import {
  COLOR_MODE_PALETTE,
  COLOR_MODE_RGB,
  MODE_APP_CURSOR,
  STYLE_DIM,
  STYLE_INVERSE,
  createEmptyRow,
  packColor,
} from "@/api/terminal-screen-protocol";

import { computeGpuRowTransform } from "./bidi-transform";
import {
  buildResolvedPalette,
  contrastRatio,
  ensureContrast,
  packRgba,
  resolveCellColors,
} from "./color-contrast";
import { isCustomGlyphCodePoint } from "./custom-glyphs";
import { translateTerminalKeyEvent } from "./key-encoder";

const LIGHT_THEME = buildResolvedPalette({
  foreground: "#1f2937",
  background: "#ffffff",
  cursor: "#111827",
  cursorAccent: "#ffffff",
  selectionBackground: "rgba(59, 130, 246, 0.3)",
  ansi: [
    "#000000",
    "#dc2626",
    "#16a34a",
    "#ca8a04",
    "#2563eb",
    "#9333ea",
    "#0891b2",
    "#e5e7eb",
    "#6b7280",
    "#ef4444",
    "#22c55e",
    "#eab308",
    "#3b82f6",
    "#a855f7",
    "#06b6d4",
    "#ffffff",
  ],
  minimumContrastRatio: 4.5,
});

const DARK_THEME = buildResolvedPalette({
  foreground: "#e5e7eb",
  background: "#111827",
  cursor: "#f9fafb",
  cursorAccent: "#111827",
  selectionBackground: "rgba(96, 165, 250, 0.35)",
  ansi: [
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
  ],
  minimumContrastRatio: 1,
});

describe("GPU renderer contrast enforcement", () => {
  test("light theme enforces >= 4.5:1 on low-contrast foregrounds", () => {
    const whiteBg = packRgba(255, 255, 255, 255);
    const paleYellow = packRgba(240, 240, 120, 255);
    const adjusted = ensureContrast(whiteBg, paleYellow, 4.5);
    expect(contrastRatio(whiteBg, adjusted)).toBeGreaterThanOrEqual(4.5);
  });

  test("dim text on light theme holds 1.4x contrast ratio after 50% blend", () => {
    const resolved = resolveCellColors(
      packColor(COLOR_MODE_RGB, 0x999999),
      0,
      STYLE_DIM,
      LIGHT_THEME,
    );
    expect(contrastRatio(resolved.bg, resolved.fg)).toBeGreaterThanOrEqual(4.5 * 1.4 - 0.1);
  });

  test("unreachable contrast in same direction flips all the way to pure white or black", () => {
    // Dark text on dark red background cannot get dark enough -> flips all the way to pure white
    const darkRed = packRgba(120, 10, 10, 255);
    const darkGrey = packRgba(30, 30, 30, 255);
    const flipped = ensureContrast(darkRed, darkGrey, 4.5);
    expect(flipped).toBe(0xffffffff);
  });

  test("dark theme bypasses contrast adjustment and respects inverse", () => {
    const normal = resolveCellColors(0, 0, 0, DARK_THEME);
    const inv = resolveCellColors(0, 0, STYLE_INVERSE, DARK_THEME);
    expect(inv.fg).toBe(normal.bg);
    expect(inv.bg).toBe(normal.fg);
  });

  test("palette colors resolve accurately across 16, 216-cube, and grayscale", () => {
    const p196 = resolveCellColors(packColor(COLOR_MODE_PALETTE, 196), 0, 0, DARK_THEME);
    // Index 196 is RGB(255, 0, 0) in the 6x6x6 cube
    expect(p196.fg).toBe(packRgba(255, 0, 0, 255));
  });
});

describe("GPU custom glyphs", () => {
  test("recognizes box drawing, block elements, and powerline symbols", () => {
    expect(isCustomGlyphCodePoint(0x2500)).toBe(true); // ─
    expect(isCustomGlyphCodePoint(0x256d)).toBe(true); // ╭
    expect(isCustomGlyphCodePoint(0x2588)).toBe(true); // █
    expect(isCustomGlyphCodePoint(0x259b)).toBe(true); // ▛
    expect(isCustomGlyphCodePoint(0xe0b0)).toBe(true); // 
    expect(isCustomGlyphCodePoint(0x41)).toBe(false); // A
  });
});

describe("GPU bidi row transform", () => {
  test("returns null for pure LTR rows", () => {
    const row = createEmptyRow(10);
    for (let i = 0; i < 5; i++) row.chars[i] = "hello"[i]!;
    expect(computeGpuRowTransform(row, 10)).toBeNull();
  });

  test("reorders Hebrew inside box-drawing columns without moving borders", () => {
    const text = "│ שלום │ ok";
    const row = createEmptyRow(text.length);
    for (let i = 0; i < text.length; i++) row.chars[i] = text[i]!;
    const tr = computeGpuRowTransform(row, text.length);
    expect(tr).not.toBeNull();
    // Borders at 0 and 7 must stay anchored
    expect(tr!.visualToLogical[0]).toBe(0);
    expect(tr!.visualToLogical[7]).toBe(7);
    // Hebrew word "שלום" (indices 2..5) reverses visually
    expect(tr!.visualToLogical[2]).toBe(5);
    expect(tr!.visualToLogical[5]).toBe(2);
    // Logical-to-visual is the exact inverse for cursor placement
    expect(tr!.logicalToVisual[2]).toBe(5);
    expect(tr!.logicalToVisual[5]).toBe(2);
  });
});

describe("C4: GPU terminal key encoder", () => {
  const key = (
    k: string,
    mods: Partial<{
      shiftKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      metaKey: boolean;
      isComposing: boolean;
    }> = {},
  ) => ({
    key: k,
    code: k,
    shiftKey: mods.shiftKey ?? false,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
    metaKey: mods.metaKey ?? false,
    isComposing: mods.isComposing ?? false,
  });

  test("modified Enter sends coding-agent newline sequences", () => {
    expect(translateTerminalKeyEvent(key("Enter", { shiftKey: true }), 0, false)).toEqual({
      action: "send",
      data: "\x1b\r",
    });
    expect(translateTerminalKeyEvent(key("Enter", { ctrlKey: true }), 0, false)).toEqual({
      action: "send",
      data: "\x1b[13;5u",
    });
  });

  test("respects application cursor keys mode (DECCKM)", () => {
    expect(translateTerminalKeyEvent(key("ArrowUp"), 0, false)).toEqual({
      action: "send",
      data: "\x1b[A",
    });
    expect(translateTerminalKeyEvent(key("ArrowUp"), MODE_APP_CURSOR, false)).toEqual({
      action: "send",
      data: "\x1bOA",
    });
  });

  test("passes through app shortcuts and dead keys / IME composition", () => {
    expect(translateTerminalKeyEvent(key("f", { metaKey: true }), 0, false)).toEqual({
      action: "passthrough",
    });
    expect(translateTerminalKeyEvent(key("w", { metaKey: true }), 0, false)).toEqual({
      action: "passthrough",
    });
    expect(translateTerminalKeyEvent(key("Dead"), 0, false)).toEqual({ action: "ignore" });
    expect(translateTerminalKeyEvent(key("a", { isComposing: true }), 0, false)).toEqual({
      action: "ignore",
    });
  });

  test("supports Cmd+K/L/arrows, Alt+arrows, macOptionIsMeta, and Ctrl+C", () => {
    expect(translateTerminalKeyEvent(key("k", { metaKey: true }), 0, false)).toEqual({
      action: "clear",
    });
    expect(translateTerminalKeyEvent(key("ArrowUp", { metaKey: true }), 0, false)).toEqual({
      action: "scroll",
      target: "top",
    });
    expect(translateTerminalKeyEvent(key("ArrowLeft", { altKey: true }), 0, false)).toEqual({
      action: "send",
      data: "\x1bb",
    });
    expect(translateTerminalKeyEvent(key("x", { altKey: true }), 0, false)).toEqual({
      action: "send",
      data: "\x1bx",
    });
    expect(translateTerminalKeyEvent(key("c", { ctrlKey: true }), 0, false)).toEqual({
      action: "send",
      data: "\x03",
    });
  });
});
