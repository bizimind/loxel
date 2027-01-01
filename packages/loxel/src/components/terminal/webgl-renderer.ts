/**
 * WebGL renderer lifecycle for a terminal.
 *
 * The WebGL renderer draws block elements and box-drawing characters as custom glyphs that fill
 * the cell exactly (like native terminals), where the DOM renderer's font glyphs leave seams under
 * line height and fractional cell widths. vite.config.ts snaps those glyphs and the cell width to
 * whole device pixels.
 *
 * Chromium allows ~16 live WebGL contexts per window and force-loses the oldest beyond that. A
 * terminal keeps its context while hidden: switching to the DOM renderer redraws every row on the
 * main thread, which stalls the window (worse the busier the terminal). Only once the window's
 * terminals hold more than `CONTEXT_BUDGET` contexts do the ones hidden longest fall back to the DOM
 * renderer, when the window is idle; they re-acquire WebGL when shown again (which also retries after
 * a context loss).
 *
 * Bidirectional text is drawn by the WebGL renderer only: a row transform (see bidi-row.ts) tells
 * it which cell to draw in each column.
 */

import { WebglAddon } from "@xterm/addon-webgl";
import type { Terminal } from "@xterm/xterm";

import { frontendLog } from "@/lib/frontend-logger";

import { type RowTransform, computeRowTransform } from "./bidi-row";

declare module "@xterm/addon-webgl" {
  interface WebglAddon {
    /**
     * Added by the `xtermWebglPatches` Vite plugin. The renderer calls `transform` for every row it
     * draws, with the row's index in the active buffer, and draws the row as it says (as is when it
     * returns undefined). Refresh the terminal after changing it.
     */
    setRowTransform(transform: ((row: number) => RowTransform | undefined) | undefined): void;
  }
}

const log = frontendLog.child("terminal");

/**
 * WebGL contexts a window's terminals hold at most: 24 in Electron (main raises Chromium's cap to
 * 32 with `--max-active-webgl-contexts`), 12 in a plain browser (under Chromium's default 16).
 */
function contextBudget(): number {
  return typeof window !== "undefined" && window.electronAPI !== undefined ? 24 : 12;
}

/**
 * The terminals holding a WebGL context, each with when it was hidden (undefined while shown).
 * Over the budget, the ones hidden longest give theirs up.
 */
const holders = new Map<() => void, number | undefined>();
let evictLater = 0;

/** Give up the contexts of the terminals hidden longest, down to the budget, once the window is idle. */
function scheduleEviction(): void {
  const budget = contextBudget();
  if (holders.size <= budget || evictLater) return;
  evictLater = requestIdleCallback(
    (deadline) => {
      evictLater = 0;
      const limit = contextBudget();
      // Holders may have left since it was scheduled (closed, or lost their context)
      if (holders.size <= limit) return;
      const hidden = [...holders].filter(([, hiddenAt]) => hiddenAt !== undefined);
      hidden.sort(([, a], [, b]) => (a ?? 0) - (b ?? 0));
      const excess = hidden.slice(0, holders.size - limit);
      let evicted = 0;
      for (const [release] of excess) {
        if (evicted > 0 && deadline.timeRemaining() < 8) break;
        release();
        evicted++;
      }
      if (holders.size > limit && hidden.length > evicted) scheduleEviction();
    },
    { timeout: 2000 },
  );
}

export interface WebglRenderer {
  /**
   * Whether the terminal is on screen: shown, it switches to the WebGL renderer (no-op until the
   * terminal is open); hidden, it keeps the renderer until the budget needs its context.
   */
  setShown(shown: boolean): void;
  /** Switch back to the DOM renderer and release the WebGL context. */
  detach(): void;
  /** Draw right-to-left text in display order (or not), redrawing the screen on a change. */
  setBidiText(enabled: boolean): void;
}

/**
 * @param onContextLoss Runs after an unrequested fallback to the DOM renderer (GPU reset, context
 * cap), whose cell metrics differ, so the caller can refit.
 */
export function createWebglRenderer(
  terminal: Terminal,
  terminalId: string,
  onContextLoss: () => void,
): WebglRenderer {
  let addon: WebglAddon | null = null;
  let bidiText = false;

  const rowTransform = (row: number) =>
    computeRowTransform(terminal.buffer.active, row, terminal.cols);
  const applyBidiText = (target: WebglAddon) =>
    target.setRowTransform(bidiText ? rowTransform : undefined);

  const dispose = ({ releaseContext }: { releaseContext: boolean }) => {
    holders.delete(release);
    if (!addon) return;
    const canvases = terminal.element ? [...terminal.element.querySelectorAll("canvas")] : [];
    addon.dispose();
    addon = null;
    if (!releaseContext) return;
    // The addon leaves its context to GC, which counts against the cap until then. getContext
    // returns the existing context (null for xterm's 2D canvases), never creating a new one.
    for (const canvas of canvases) {
      canvas.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
    }
  };

  const release = () => dispose({ releaseContext: true });

  const attach = () => {
    if (addon || !terminal.element) return;
    try {
      const next = new WebglAddon();
      next.onContextLoss(() => {
        log.warn("WebGL context lost, falling back to DOM renderer", { terminalId });
        dispose({ releaseContext: false });
        onContextLoss();
      });
      // Before loading, so the first frame already uses it.
      applyBidiText(next);
      terminal.loadAddon(next);
      addon = next;
    } catch (error) {
      log.warn("WebGL renderer unavailable, using DOM renderer", { terminalId, error });
    }
  };

  return {
    setShown(shown) {
      if (shown) {
        attach();
        if (addon) holders.set(release, undefined);
      } else if (addon) {
        holders.set(release, holders.get(release) ?? performance.now());
      }
      scheduleEviction();
    },
    detach: release,
    setBidiText(enabled) {
      if (enabled === bidiText) return;
      bidiText = enabled;
      if (!addon) return;
      applyBidiText(addon);
      terminal.refresh(0, terminal.rows - 1);
    },
  };
}
