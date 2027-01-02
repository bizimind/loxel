import type { GlyphAtlas } from "../../src/terminal-renderer/glyph-atlas";
import type { TerminalRenderer } from "../../src/terminal-renderer/renderer";
import type { TerminalView } from "../../src/terminal-renderer/terminal-view";
/**
 * Runs in the terminal renderer's worker, where the benchmark evaluates it: reports when a terminal
 * drew the text a measurement waits for, and what the renderer did. The calls are those of
 * page-probe.ts, for terminals drawn by xterm.js.
 */
import { subscriptionOf } from "../../src/terminal-screen/screen-frame";
import { cellText } from "../../src/terminal-screen/screen-row";
import { rowText } from "../../src/terminal-screen/screen-text";

const { terminalRenderer: renderer } = globalThis as unknown as {
  terminalRenderer: TerminalRenderer;
};

const clock = () => performance.timeOrigin + performance.now();
const waits = new Map<string, Promise<number>>();
const watched = new Map<string, number[]>();
interface Wait {
  terminalId: string;
  text: string;
  resolve: (at: number) => void;
}
const pending = new Set<Wait>();

function shows(view: TerminalView, text: string): boolean {
  const first = view.cellAt({ x: 0, y: 0 }, false)?.line ?? 0;
  const height = view.screen?.rows.length ?? 0;
  for (let line = first + height - 1; line >= first; line--) {
    const row = view.rowAt(line);
    if (!row) continue;
    let shown = "";
    for (let column = 0; column < row.cells.length / 3; column++)
      shown += cellText(row, column) || " ";
    if (shown.includes(text)) return true;
  }
  return false;
}

/** What was drawn of each terminal the first time that it showed any text. */
export interface FirstPicture {
  at: number;
  size: string;
  /** The size of its panel then, in cells. */
  panel: string;
  text: string;
}
const firstPictures = new Map<string, FirstPicture>();

renderer.onDrawn = (views) => {
  // The frame is submitted: what follows is the GPU's and the display's.
  const at = clock();
  for (const view of views) {
    // One drawn ahead, in case its tab is clicked, is on no screen.
    if (!view.isShown) continue;
    watched.get(view.terminalId)?.push(at);
    if (!firstPictures.has(view.terminalId)) {
      const text = view.screenText().join("\n").trim();
      const size = `${view.screen?.cols}x${view.screen?.rows.length}`;
      const { size: room } = view as unknown as { size: { cols: number; rows: number } | null };
      const panel = `${room?.cols}x${room?.rows}`;
      if (text) firstPictures.set(view.terminalId, { at, size, panel, text });
    }
    for (const wait of pending) {
      if (wait.terminalId !== view.terminalId || !shows(view, wait.text)) continue;
      pending.delete(wait);
      wait.resolve(at);
    }
  }
};

/** Bytes that came for each terminal, by its ID. */
const bytesByTerminal = new Map<string, number>();
// Every message passes here, whichever view it is for.
const inside = renderer as unknown as {
  receiveBinary(connection: unknown, message: Uint8Array): void;
  views: Map<number, { view: TerminalView }>;
};
const receiveBinary = inside.receiveBinary.bind(renderer);
/** Time spent on messages since the last frame, which is the frame's too. */
let messageMs = 0;
const frameMs: number[] = [];
inside.receiveBinary = (connection, message) => {
  const view = inside.views.get(subscriptionOf(message))?.view;
  const id = view?.terminalId ?? "unknown";
  bytesByTerminal.set(id, (bytesByTerminal.get(id) ?? 0) + message.byteLength);
  const startedAt = performance.now();
  const before = renderer.stats.frameMs.length;
  receiveBinary(connection, message);
  // Drawing at once is counted as drawing.
  const drawn = renderer.stats.frameMs.slice(before).reduce((sum, ms) => sum + ms, 0);
  messageMs += Math.max(0, performance.now() - startedAt - drawn);
};
/** The worker's time in each of the display's frames: what came, and what was drawn. */
let drawnBefore = 0;
const everyFrame = () => {
  const { frameMs: draws } = renderer.stats;
  let ms = messageMs;
  for (const draw of draws.slice(Math.min(drawnBefore, draws.length))) ms += draw;
  drawnBefore = draws.length;
  messageMs = 0;
  if (ms > 0) frameMs.push(ms);
  requestAnimationFrame(everyFrame);
};
requestAnimationFrame(everyFrame);

const probe = {
  firstPicture: (terminalId: string): FirstPicture | null => firstPictures.get(terminalId) ?? null,
  arm(token: string, terminalId: string, text: string, timeoutMs: number): void {
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    promise.catch(() => {});
    waits.set(token, promise);
    const wait: Wait = { terminalId, text, resolve };
    pending.add(wait);
    setTimeout(() => {
      if (pending.delete(wait)) reject(new Error(`"${text}" was not drawn in ${timeoutMs} ms`));
    }, timeoutMs);
  },
  armed(token: string): Promise<number> {
    const wait = waits.get(token);
    if (!wait) throw new Error(`Nothing waits under ${token}`);
    return wait.finally(() => waits.delete(token));
  },
  watchDraws(ids: string[]): void {
    for (const id of ids) watched.set(id, []);
  },
  takeDraws(): Record<string, number[]> {
    return Object.fromEntries([...watched].map(([id, times]) => [id, times.splice(0)]));
  },
  topLine(terminalId: string): number | null {
    const view = renderer.viewOf(terminalId);
    const row = view?.rowAt(view.cellAt({ x: 0, y: 0 }, false)?.line ?? 0);
    if (!row) return null;
    let text = "";
    for (let column = 0; column < row.cells.length / 3; column++)
      text += cellText(row, column) || " ";
    const number = /LINE-(\d+)-/.exec(text)?.[1];
    return number === undefined ? null : Number(number);
  },
  /** The lines a terminal shows, scrolled where it is. */
  rowsOf(terminalId: string): string[] {
    const view = renderer.viewOf(terminalId);
    const first = view?.cellAt({ x: 0, y: 0 }, false)?.line;
    if (!view || first === undefined) return [];
    return Array.from({ length: view.screen?.rows.length ?? 0 }, (_, row) => {
      const shown = view.rowAt(first + row);
      return shown ? rowText(shown).text : "(not here yet)";
    });
  },
  /** What a terminal's view holds, and whether all of it is drawn; null without a view. */
  viewState(terminalId: string): { rows: string[]; isDrawn: boolean; why: string } | null {
    const view = renderer.viewOf(terminalId);
    if (!view) return null;
    const { isShown, isDirty, canvas, screen } = view;
    const why = JSON.stringify({ isShown, isDirty, hasCanvas: !!canvas, hasScreen: !!screen });
    return { rows: view.screenText(), isDrawn: isShown && !isDirty && !!canvas, why };
  },
  /** The size of a cell in CSS pixels. */
  cellSize(devicePixelRatio: number): { width: number; height: number } {
    const { atlas } = renderer as unknown as { atlas: GlyphAtlas };
    const { cellWidth, cellHeight } = atlas.metrics;
    return { width: cellWidth / devicePixelRatio, height: cellHeight / devicePixelRatio };
  },
  takeStats() {
    const { frameMs: draws, ...stats } = renderer.stats;
    draws.length = 0;
    drawnBefore = 0;
    const bytes = Object.fromEntries(bytesByTerminal);
    bytesByTerminal.clear();
    return { ...stats, frameMs: frameMs.splice(0), bytesByTerminal: bytes };
  },
};

export type WorkerProbe = typeof probe;
Object.assign(globalThis, { benchProbe: probe });
