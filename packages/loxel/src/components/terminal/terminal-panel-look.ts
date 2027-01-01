/** The look of a window's terminals, from its settings. */
import { useSyncExternalStore } from "react";

import { toHexColor } from "@/lib/css-color";
import { type ResolvedFont, resolveFont } from "@/lib/font-settings";
import { type LoxelTheme, resolveTheme, xtermColorOptions } from "@/lib/loxel-theme";
import { readThemeTokens } from "@/lib/theme-stylesheet";
import { useSettingsStore } from "@/store/settings-store";
import { useUIStore } from "@/store/ui";
import type { TerminalLook } from "@/terminal-renderer/terminal-look";

import { terminalFontWeights } from "./terminal-panel";

const ANSI = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;
const BRIGHT = [
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

/** A CSS color as 0xRRGGBB, over `background` if it is translucent. */
function parseColor(color: string, background: number): number {
  const hex = toHexColor(color).slice(1);
  const value = Number.parseInt(hex.slice(0, 6), 16);
  if (hex.length < 8) return value;
  const alpha = Number.parseInt(hex.slice(6, 8), 16) / 255;
  let blended = 0;
  for (const bits of [16, 8, 0]) {
    const under = (background >> bits) & 0xff;
    blended |= (under + Math.round((((value >> bits) & 0xff) - under) * alpha)) << bits;
  }
  return blended;
}

// One look for the window, kept here rather than worked out in each terminal: reading a theme is
// slow, and hundreds of terminals would each listen to every setting.
const listeners = new Set<() => void>();
let look: TerminalLook | null = null;
let inputs: readonly unknown[] = [];
let ratioQuery: MediaQueryList | null = null;

function update(): void {
  const { themes, fonts, terminal } = useSettingsStore.getState();
  const theme = resolveTheme(themes, useUIStore.getState().darkMode);
  const font = resolveFont(fonts, "terminal");
  const { devicePixelRatio } = window;
  const now = [theme, font.stack, font.size, font.family, devicePixelRatio, terminal.bidiText];
  if (look && now.every((input, index) => input === inputs[index])) return;
  inputs = now;
  look = createLook(theme, font, devicePixelRatio, terminal.bidiText);
  for (const listener of listeners) listener();
}

/** A query matches the current ratio only, so it is made again after each change. */
function watchRatio(): void {
  ratioQuery?.removeEventListener("change", onRatioChange);
  ratioQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  ratioQuery.addEventListener("change", onRatioChange);
}
function onRatioChange(): void {
  watchRatio();
  update();
}

function currentLook(): TerminalLook {
  if (!look) {
    useSettingsStore.subscribe(update);
    useUIStore.subscribe(update);
    watchRatio();
    update();
  }
  return look!;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** How the window's terminals look, from its settings and its display. */
export const useTerminalLook = (): TerminalLook => useSyncExternalStore(subscribe, currentLook);

function createLook(
  theme: LoxelTheme,
  font: ResolvedFont,
  devicePixelRatio: number,
  bidiText: boolean,
): TerminalLook {
  const surface = toHexColor(readThemeTokens(theme, ["editor-surface"])["editor-surface"] ?? "");
  const { theme: colors, minimumContrastRatio } = xtermColorOptions(theme, surface);
  const background = parseColor(surface, 0);
  const color = (name: keyof typeof colors) => parseColor(colors[name] ?? "", background);
  const { fontWeight, fontWeightBold } = terminalFontWeights(font);
  return {
    font: { family: font.stack, size: font.size, weight: fontWeight, weightBold: fontWeightBold },
    theme: {
      foreground: color("foreground"),
      background,
      cursor: color("cursor"),
      selection: color("selectionBackground"),
      ansi: [...ANSI, ...BRIGHT].map(color),
      minimumContrast: minimumContrastRatio,
    },
    devicePixelRatio,
    bidiText,
  };
}
