/** What both ways of showing a terminal, with xterm.js and from streamed screens, share. */
import type { DockviewPanelApi } from "dockview-react";

import { BUNDLED_FONT_FAMILY, type ResolvedFont } from "@/lib/font-settings";

/** The bundled font's weights; a font the user picks gets the regular and bold it ships with. */
const BUNDLED_FONT_WEIGHTS = { fontWeight: "400", fontWeightBold: "500" } as const;
const PICKED_FONT_WEIGHTS = { fontWeight: "normal", fontWeightBold: "bold" } as const;

export const terminalFontWeights = (font: ResolvedFont) =>
  font.family === null ? BUNDLED_FONT_WEIGHTS : PICKED_FONT_WEIGHTS;

const TERMINAL_FONT_TIMEOUT_MS = 2000;

/**
 * Resolve once the bundled terminal font's faces are loaded, failed, or timed out. They back a font
 * the user picks too, which is installed and needs no loading. xterm measures the cell
 * grid and the WebGL renderer rasterizes glyphs on open, and neither re-checks when a web font
 * swaps in, so opening earlier would bake the fallback font into the grid and the glyph atlas.
 */
export function loadTerminalFont(): Promise<unknown> {
  // Load the family's FontFace objects directly: Chromium's document.fonts.load() matches no faces
  // for this family (its local() fallback face for U+23FA in index.css breaks matching) and
  // resolves without loading anything.
  const faces = [...document.fonts].filter(
    (face) => face.family.replaceAll('"', "") === BUNDLED_FONT_FAMILY.terminal,
  );
  const loaded = Promise.allSettled(faces.map((face) => face.load()));
  const timeout = new Promise((resolve) => {
    setTimeout(resolve, TERMINAL_FONT_TIMEOUT_MS);
  });
  return Promise.race([loaded, timeout]);
}

/** Open a URL: Cmd+click opens in browser panel, plain click opens in system browser. */
export function openUrl(event: MouseEvent, url: string) {
  try {
    const { protocol } = new URL(url);
    if (protocol !== "https:" && protocol !== "http:") return;
  } catch {
    return;
  }
  if (event.metaKey) {
    window.dispatchEvent(new CustomEvent("loxel-create-browser", { detail: { url } }));
  } else {
    window.open(url);
  }
}

/**
 * Whether the panel is on screen. A panel can be its group's active tab, and so count as visible,
 * while its group is hidden behind a maximized one.
 */
export function isOnScreen(panelApi: DockviewPanelApi): boolean {
  return panelApi.isVisible && panelApi.group.api.isVisible;
}

/**
 * The user's events that make a view the terminal's active one. Listened for in the capture phase,
 * so the claim goes out before the input xterm sends for the same event.
 */
export const CLAIM_EVENTS = ["keydown", "paste", "mousedown", "compositionstart", "focus"] as const;
export const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);
