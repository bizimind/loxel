/**
 * One terminal panel in the renderer: the screen its host streams to it, the lines of its history
 * the user scrolled to, what is selected, matched and pointed at, and the picture of it all.
 */
import { computeScreenRowTransform } from "@/components/terminal/bidi-row";
import type { DecodedFrame, HistoryPage } from "@/terminal-screen/screen-frame";
import { isDrawnByProgram, type ScreenState } from "@/terminal-screen/screen-model";
import { ScreenReceiver } from "@/terminal-screen/screen-receiver";
import { CELL_WORDS, type ScreenRow, widthOf } from "@/terminal-screen/screen-row";
import {
  type CellPosition,
  rangeText,
  rowText,
  type SearchMatch,
  type TextRange,
} from "@/terminal-screen/screen-text";
import { EMPTY_ROW, resizeLines, type TerminalLines } from "@/terminal-screen/xterm/resize-lines";

import { ColorResolver, MATCH_BACKGROUND } from "./cell-colors";
import type { GlyphAtlas } from "./glyph-atlas";
import type { GpuBackend, GpuSurface, Picture } from "./gpu-backend";
import { LineCache } from "./line-cache";
import type { CanvasSize, PointerPlace, ViewState } from "./renderer-messages";
import { NO_MARKS, paintRow, PAINTED_WORDS, type RowMarks } from "./row-painter";
import { Selection } from "./selection";
import type { TerminalLook } from "./terminal-look";
import { keysToCell } from "./xterm/move-to-cell";

/** The outline of a search match, over what is around it. */
const MATCH_OUTLINE_ALPHA = 0x80;
/**
 * How many screens of history are kept beside the screen, to fill a panel that grows: enough for one
 * this many columns wide, whose lines take more rows now.
 */
const WIDEST_PANEL = 400;
const MIN_SCREENS_KEPT = 2;
const MAX_SCREENS_KEPT = 8;
/** The rows at the top of a screen that say which lines they are. */
const ROWS_TO_MATCH = 4;
const SCROLLBAR_WIDTH = 8;
const SCROLLBAR_MIN_HEIGHT = 20;

const pack = (color: number, alpha = 0xff): number =>
  (((color >> 16) & 0xff) | (color & 0xff00) | ((color & 0xff) << 16) | (alpha << 24)) >>> 0;

/** A canvas to draw on, for a display with this many pixels to a CSS pixel. */
interface PanelSurface {
  canvasId: number;
  surface: GpuSurface;
  devicePixelRatio: number;
}

/** Give a canvas a size, unless it has it: even the same one blanks it. */
export function sizeCanvas(canvas: OffscreenCanvas, { width, height }: CanvasSize): void {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

export interface ViewHost {
  requestHistory(first: number, count: number): number;
  /** The view has something new to draw. */
  changed(): void;
}

export class TerminalView {
  readonly receiver = new ScreenReceiver();
  readonly selection = new Selection();
  private readonly history: LineCache;
  isShown = false;
  /** Hidden, and drawn all the same: it may be shown next. */
  isWarm = false;
  /** Whether it holds nothing that can be had again: it was not shown yet, or not for a while. */
  isReleased = true;
  isFocused = false;
  /** Whether it was ever focused: the cursor shows from then on. */
  private wasFocused = false;
  /** Whether a blinking cursor is in its visible half. */
  isCursorOn = true;
  /** The numbering that everything kept by line number goes by. */
  private generation: number | null = null;
  /** The line at the top while the user has scrolled up; null while the view follows the output. */
  private scrolledTo: number | null = null;
  /** How far between two lines the user scrolled, of a line: above the one at the top when negative. */
  private partOfLine = 0;
  private isScrollbarShown = false;
  matches: readonly SearchMatch[] = [];
  activeMatch = -1;
  /** The cells of the link under the pointer, underlined. */
  private link: { line: number; from: number; to: number }[] = [];

  /** Null while the view is hidden for long: canvases are what a hidden terminal costs most. */
  canvas: OffscreenCanvas | null = null;
  private canvasSize: CanvasSize = { width: 1, height: 1 };
  private canvasId = 0;
  private surface: PanelSurface | null = null;
  /** Those of the canvases before, drawn on until the page shows the newest. */
  private replaced: PanelSurface[] = [];
  private picture: Picture | null = null;
  private underlineRows: number[][] = [];
  private colors: ColorResolver | null = null;
  private colorsOf: ReadonlyMap<number, number> | null = null;
  private atlas: GlyphAtlas | null = null;
  /** The size of the panel; null while the terminal has another window's. */
  private size: { cols: number; rows: number } | null = null;
  /** Whether `size` is known: nothing is drawn before, which would be at another size. */
  private isSized = false;
  /** The screen as it will be at the panel's size, until the host's is, and the lines above it. */
  private fitted: { screen: ScreenState; above: readonly ScreenRow[] } | null = null;
  /** Rows to paint again, by their place in the view; all when null. */
  private stale: Set<number> | null = null;
  /** Whether anything has to be drawn, with rows painted again or not. */
  isDirty = true;

  constructor(
    readonly id: number,
    readonly terminalId: string,
    private look: TerminalLook,
    private readonly host: ViewHost,
  ) {
    this.history = new LineCache((first, count) => host.requestHistory(first, count));
  }

  /** The screen shown: the host's, or what it will be at the panel's size. */
  get screen(): ScreenState | null {
    return this.fitted?.screen ?? this.receiver.screen;
  }

  // --- What the terminal shows

  /** Take in a decoded frame. `before` is the host's screen it changed. */
  applyFrame(frame: DecodedFrame, before: ScreenState | null): void {
    const { state, changed } = frame;
    const isRenumbered = this.generation !== null && this.generation !== state.generation;
    if (this.generation !== state.generation) {
      const above = before ? this.linesAfterResize(before, state) : [];
      this.history.startOver(state.generation);
      for (const [index, row] of above.entries()) {
        this.history.remember(state.top - above.length + index, row);
      }
    }
    this.generation = state.generation;
    if (isRenumbered) {
      // The lines have new numbers: nothing that points at one still holds.
      this.scrolledTo = null;
      this.selection.clear();
      this.matches = [];
      this.link = [];
      this.stale = null;
    }
    if (before && before.modes.isAlternate !== state.modes.isAlternate) {
      this.scrolledTo = null;
      this.selection.clear();
      this.stale = null;
    }
    if (!before || before.cols !== state.cols || before.rows.length !== state.rows.length) {
      this.stale = null;
    }
    if (!state.modes.isAlternate) this.selection.trim(state.historyStart);
    if (this.scrolledTo !== null && this.scrolledTo < state.historyStart) {
      this.scrolledTo = state.historyStart;
      this.stale = null;
    }
    if (before) this.followHistory(before, state);
    // Shown again where the user had left it.
    if (!before) this.fetchLines(state);
    // What is marked by line number moves with the text, whose rows the frame may not name.
    const isMarked = this.selection.range !== null || this.matches.length > 0;
    if (before && before.top !== state.top && isMarked) this.stale = null;
    this.fit();
    const shift = state.top - this.firstLine(state);
    for (const y of changed) this.markRow(y + shift);
    if (before) this.markRow(before.cursorY + shift);
    this.markRow(state.cursorY + shift);
    this.redraw();
  }

  /** Output moved lines into the history: keep those, and have the ones in view. */
  private followHistory(before: ScreenState, state: ScreenState): void {
    if (before.generation !== state.generation || before.top === state.top) return;
    for (let line = before.top; line < state.top; line++) {
      const row = before.rows[line - before.top];
      if (!row) break;
      // From the cursor on, more may have been printed on a line before it went.
      this.history.remember(line, row, line < before.top + before.cursorY);
    }
    if (this.scrolledTo === null) this.history.forgetSeen(state.top - this.linesKept(state));
    else if (before.top < this.scrolledTo + state.rows.length) this.fetchLines(state);
  }

  // --- The panel's size

  /**
   * The size of the panel, which the terminal is shown at from now on, before its host knows; null
   * for the size the terminal has in the window it is used in.
   */
  setSize(size: { cols: number; rows: number } | null): void {
    if (this.isSized && size?.cols === this.size?.cols && size?.rows === this.size?.rows) return;
    if (!this.isSized) this.redraw();
    this.isSized = true;
    this.size = size;
    if (!this.receiver.screen) return;
    const was = this.screen;
    this.fit();
    const is = this.screen;
    if (was?.cols === is?.cols && was?.rows.length === is?.rows.length) return;
    this.scrolledTo = null;
    this.selection.clear();
    this.matches = [];
    this.link = [];
    this.redraw();
  }

  /** How many lines above the screen are kept: as many as it can take to fill a larger panel. */
  private linesKept(screen: ScreenState): number {
    const screens = Math.ceil(WIDEST_PANEL / screen.cols);
    const kept =
      screen.rows.length * Math.max(MIN_SCREENS_KEPT, Math.min(screens, MAX_SCREENS_KEPT));
    return screen.modes.isAlternate ? 0 : Math.min(kept, screen.top - screen.historyStart);
  }

  /** Ask for the lines above the screen that were never seen, for the next resize. */
  fillHistory(): void {
    const { screen } = this.receiver;
    if (!screen) return;
    const first = screen.top - this.linesKept(screen);
    for (let line = screen.top - 1; line >= first; line--) {
      if (this.history.getFinal(line)) continue;
      this.history.want(first, line + 1, screen.generation);
      return;
    }
  }

  /**
   * The host's screen with the lines known above it, for a resize to `rows` rows. Lines there are
   * that are not here are blank ones (`EMPTY_ROW`), as many as could come into view, rather than
   * left out: what there is would be taken for the first.
   */
  private linesOf(screen: ScreenState, rows: number): TerminalLines {
    const above: ScreenRow[] = [];
    const first = screen.top - this.linesKept(screen);
    for (let line = screen.top - 1; line >= first; line--) {
      const row = this.history.getFinal(line);
      if (!row) break;
      above.push(row);
    }
    above.reverse();
    const unknown = Math.min(
      screen.modes.isAlternate ? 0 : screen.top - screen.historyStart - above.length,
      screen.rows.length + rows,
    );
    return {
      cols: screen.cols,
      rows: screen.rows.length,
      lines: [...Array.from({ length: unknown }, () => EMPTY_ROW), ...above, ...screen.rows],
      top: unknown + above.length,
      cursorX: screen.cursorX,
      cursorY: screen.cursorY,
    };
  }

  /** Lay the host's screen out at the panel's size, where that is another. */
  private fit(): void {
    const { size } = this;
    const { screen } = this.receiver;
    const wasFitted = this.fitted !== null;
    this.fitted = null;
    if (size && screen && (size.cols !== screen.cols || size.rows !== screen.rows.length)) {
      const after = resizeLines(
        this.linesOf(screen, size.rows),
        size,
        !isDrawnByProgram(screen.modes),
      );
      this.fitted = {
        screen: {
          ...screen,
          cols: size.cols,
          rows: Array.from(
            { length: size.rows },
            (_, row) => after.lines[after.top + row] ?? EMPTY_ROW,
          ),
          cursorX: after.cursorX,
          cursorY: after.cursorY,
        },
        above: after.lines.slice(0, after.top),
      };
    }
    if (wasFitted || this.fitted) this.stale = null;
  }

  /**
   * The lines above `state`, the host's screen after a resize, by laying `before` and those above
   * it out at that size: what the host did too. None where the program printed more than can be told.
   */
  private linesAfterResize(before: ScreenState, state: ScreenState): readonly ScreenRow[] {
    const isResize = before.cols !== state.cols || before.rows.length !== state.rows.length;
    if (!isResize || before.modes.isAlternate || state.modes.isAlternate) return [];
    const size = { cols: state.cols, rows: state.rows.length };
    const { lines, top } = resizeLines(this.linesOf(before, size.rows), size, true);
    const wanted = state.rows.slice(0, ROWS_TO_MATCH).map((row) => rowText(row).text);
    // Erased: what was there did not move into the history.
    if (wanted.every((text) => text === "")) return [];
    for (let first = top; first < lines.length; first++) {
      const isMatch = wanted.every((text, index) => {
        const line = lines[first + index];
        return line !== undefined && rowText(line).text === text;
      });
      if (!isMatch) continue;
      if (first === 0) return [];
      let known = lines.lastIndexOf(EMPTY_ROW, first - 1) + 1;
      // The end of a line whose start is not here is not wrapped as the whole line is.
      if (known > 0) while (known < first && lines[known]!.isWrapped) known++;
      return lines.slice(Math.max(known, first - (state.top - state.historyStart)), first);
    }
    return [];
  }

  /** The number of the line at the top of the view. */
  private firstLine(screen: ScreenState): number {
    return this.scrolledTo === null ? screen.top : Math.min(this.scrolledTo, screen.top);
  }

  rowAt = (line: number): ScreenRow | null => {
    const { screen } = this;
    if (!screen) return null;
    if (line >= screen.top) return screen.rows[line - screen.top] ?? null;
    return this.fitted?.above.at(line - screen.top) ?? this.history.get(line);
  };

  /** A line of the history that is here as the host has it. */
  finalRowAt = (line: number): ScreenRow | null => this.history.getFinal(line);

  receiveHistory(page: HistoryPage): void {
    const { screen } = this;
    // Also without a screen, or the page would count as asked for until the connection is lost.
    const isWanted = this.history.receive(page, screen ? this.firstLine(screen) : page.first);
    if (!isWanted || !screen) return;
    this.fit();
    this.stale = null;
    this.redraw();
  }

  /** Ask for the lines on screen that are missing, and some around them. */
  private fetchLines(screen: ScreenState): void {
    const first = this.firstLine(screen);
    if (first >= screen.top) return;
    const height = screen.rows.length;
    const from = Math.max(screen.historyStart, first - height * 2);
    const to = Math.min(screen.top, first + height * 2);
    this.history.want(from, to, screen.generation);
  }

  get isAtBottom(): boolean {
    return this.scrolledTo === null;
  }

  scrollBy(lines: number): void {
    const { screen } = this;
    if (screen) this.scrollToLine(this.firstLine(screen) + lines);
  }

  scrollByPixels(pixels: number): void {
    const { screen, atlas } = this;
    if (!screen || !atlas) return;
    const lineHeight = atlas.metrics.cellHeight / this.look.devicePixelRatio;
    const from = this.firstLine(screen) + this.partOfLine;
    const to = Math.max(screen.historyStart, Math.min(from + pixels / lineHeight, screen.top));
    const line = Math.round(to);
    this.scrollToLine(line);
    this.partOfLine = to - line;
  }

  scrollToLine(line: number): void {
    const { screen } = this;
    this.partOfLine = 0;
    if (!screen || screen.modes.isAlternate) return;
    const target = Math.max(screen.historyStart, Math.min(line, screen.top));
    if (target === this.firstLine(screen)) return;
    this.scrolledTo = target === screen.top ? null : target;
    this.stale = null;
    this.fetchLines(screen);
    this.redraw();
  }

  scrollToTop(): void {
    if (this.screen) this.scrollToLine(this.screen.historyStart);
  }

  scrollToBottom(): void {
    if (this.screen) this.scrollToLine(this.screen.top);
  }

  /** Bring a line into view, in its middle, if it is not there. */
  reveal(line: number): void {
    const { screen } = this;
    if (!screen) return;
    const first = this.firstLine(screen);
    const height = screen.rows.length;
    if (line < first || line >= first + height) this.scrollToLine(line - Math.floor(height / 2));
  }

  // --- Marks

  setFocused(isFocused: boolean): void {
    if (this.isFocused === isFocused) return;
    this.isFocused = isFocused;
    this.wasFocused ||= isFocused;
    this.isCursorOn = true;
    this.markCursor();
  }

  /** The cursor blinks only where the user types, and not when the program says so. */
  get isBlinking(): boolean {
    const modes = this.screen?.modes;
    return (
      this.isShown &&
      this.isFocused &&
      modes !== undefined &&
      !modes.isCursorHidden &&
      modes.cursorBlink !== false
    );
  }

  setCursorOn(isOn: boolean): void {
    if (this.isCursorOn === isOn) return;
    this.isCursorOn = isOn;
    this.markCursor();
  }

  private markCursor(): void {
    const { screen } = this;
    if (!screen) return;
    this.markRow(screen.cursorY + screen.top - this.firstLine(screen));
    this.redraw();
  }

  /** The selection, the matches or the link changed. */
  marksChanged(): void {
    this.stale = null;
    this.redraw();
  }

  setLink(cells: { line: number; from: number; to: number }[]): void {
    if (this.link.length === 0 && cells.length === 0) return;
    this.link = cells;
    this.redraw();
  }

  setScrollbarShown(isShown: boolean): void {
    if (this.isScrollbarShown === isShown) return;
    this.isScrollbarShown = isShown;
    this.redraw();
  }

  /** The cell at a place in the view; for a selection's edge, the nearer side of it. */
  cellAt(place: PointerPlace, isEdge: boolean): CellPosition | null {
    const { screen, atlas } = this;
    if (!screen || !atlas) return null;
    const { cellWidth, cellHeight } = atlas.metrics;
    const x = (place.x * this.look.devicePixelRatio) / cellWidth;
    const y = Math.floor((place.y * this.look.devicePixelRatio) / cellHeight);
    const column = isEdge ? Math.round(x) : Math.floor(x);
    return {
      line: this.firstLine(screen) + Math.max(0, Math.min(y, screen.rows.length - 1)),
      column: Math.max(0, Math.min(column, isEdge ? screen.cols : screen.cols - 1)),
    };
  }

  /** Lines to scroll by while a selection is dragged past an edge, more the farther it is. */
  overshoot(place: PointerPlace): number {
    const { screen, atlas } = this;
    if (!screen || !atlas) return 0;
    const height = (screen.rows.length * atlas.metrics.cellHeight) / this.look.devicePixelRatio;
    const past = place.y < 0 ? place.y : Math.max(0, place.y - height);
    return Math.sign(past) * Math.min(15, Math.ceil(Math.abs(past) / 10));
  }

  /** Take the selection to the cell at `place`, or over the whole line where that is past an edge. */
  extendSelection(cell: CellPosition, place: PointerPlace): void {
    const past = this.selection.isBlock ? 0 : this.overshoot(place);
    const column = past < 0 ? 0 : past > 0 ? (this.screen?.cols ?? 0) : cell.column;
    this.selection.extend({ ...cell, column }, this.rowAt);
  }

  selectAll(): void {
    const { screen } = this;
    if (!screen) return;
    const first = screen.modes.isAlternate ? screen.top : screen.historyStart;
    const last = { line: screen.top + screen.rows.length - 1, column: screen.cols };
    this.selection.selectRange({ line: first, column: 0 }, last);
    this.marksChanged();
  }

  /** The text of a range, or null when some of its lines are only on the host. */
  textOf(range: TextRange): string | null {
    for (let line = range.start.line; line <= range.end.line; line++) {
      if (!this.rowAt(line)) return null;
    }
    return rangeText(range, this.rowAt);
  }

  /** The line under a cell with the rows it wraps onto, and which character the cell is. */
  lineAt(at: CellPosition): {
    text: string;
    cells: CellPosition[];
    index: number;
    link: string | null;
  } {
    let first = at.line;
    while (this.rowAt(first)?.isWrapped && this.rowAt(first - 1)) first--;
    let text = "";
    const cells: CellPosition[] = [];
    let index = -1;
    for (let line = first; line === first || this.rowAt(line)?.isWrapped; line++) {
      const row = this.rowAt(line);
      if (!row) break;
      const { text: part, columns } = rowText(row);
      text += part;
      for (const column of columns) {
        if (line === at.line && column <= at.column) index = cells.length;
        cells.push({ line, column });
      }
      if (line === at.line && at.column > (columns.at(-1) ?? -1) + 1) index = -1;
    }
    const link = this.rowAt(at.line)?.extended?.get(at.column)?.link?.uri ?? null;
    return { text, cells, index, link };
  }

  /** The arrow keys that bring the program's cursor to a place in the view. */
  keysTo(place: PointerPlace): string {
    const { screen } = this;
    const cell = this.cellAt(place, false);
    if (!screen || !cell || !this.isAtBottom) return "";
    const from = { column: screen.cursorX, row: screen.cursorY };
    return keysToCell(
      from,
      { column: cell.column, row: cell.line - screen.top },
      {
        cols: screen.cols,
        rows: screen.rows.length,
        isAlternate: screen.modes.isAlternate,
        isApplicationCursor: screen.modes.applicationCursorKeys,
        isWrapped: (row) => screen.rows[row]?.isWrapped ?? false,
        charactersIn: (row, first, end) => {
          const cells = screen.rows[row];
          if (!cells) return 0;
          let count = 0;
          // The right half of a wide character is not one of its own.
          for (let column = first; column < end; column++) {
            if (widthOf(cells.cells[column * CELL_WORDS] ?? 0) !== 0) count++;
          }
          return count;
        },
      },
    );
  }

  /** The text of each row of the screen, for screen readers. */
  screenText(): string[] {
    return this.screen?.rows.map((row) => rowText(row).text) ?? [];
  }

  state(): ViewState | null {
    const { screen } = this;
    if (!screen) return null;
    const row = screen.cursorY + screen.top - this.firstLine(screen);
    const column = Math.min(screen.cursorX, screen.cols - 1);
    return {
      cols: screen.cols,
      rows: screen.rows.length,
      modes: screen.modes,
      cursor: row < screen.rows.length ? { column, row } : null,
      isAtBottom: this.isAtBottom,
    };
  }

  // --- Drawing

  setLook(look: TerminalLook): void {
    this.look = look;
    this.colors = null;
    this.stale = null;
    this.redraw();
  }

  private markRow(row: number): void {
    if (row >= 0) this.stale?.add(row);
  }

  redraw(): void {
    this.isDirty = true;
    this.host.changed();
  }

  /** The backend was replaced: its surfaces are gone. */
  dropSurface(): void {
    this.surface = null;
    this.replaced = [];
    this.stale = null;
    this.redraw();
  }

  /**
   * Draw on `canvas` from now on, which has `size` for as long as the view does: the page shows a
   * canvas that gets another size at its old one for a frame, stretched.
   */
  setCanvas(canvas: OffscreenCanvas, size: CanvasSize, id: number): void {
    if (this.surface) this.replaced.push(this.surface);
    this.surface = null;
    this.canvas = canvas;
    this.canvasSize = size;
    this.canvasId = id;
    this.stale = null;
  }

  /**
   * Let go of everything that can be had again: the terminal has been hidden for a while. Where it
   * was scrolled to and what was selected stay.
   */
  release(): void {
    this.isReleased = true;
    this.isWarm = false;
    this.receiver.release();
    this.fitted = null;
    this.history.clear();
    this.dropCanvas();
    this.picture = null;
    this.underlineRows = [];
    this.colors = null;
    this.stale = null;
  }

  /** There is another connection: what was asked for on the last one, or on none, will not come. */
  askAgain(): void {
    this.forgetRequests();
    if (this.screen) this.fetchLines(this.screen);
  }

  /** What was asked for will not come. */
  forgetRequests(): void {
    this.history.forgetRequests();
  }

  /** These canvases from before the newest are not this view's any more; all, where none is said. */
  dropReplaced(ids?: readonly number[]): void {
    const isDropped = ({ canvasId }: PanelSurface) => !ids || ids.includes(canvasId);
    for (const replaced of this.replaced.filter(isDropped)) {
      replaced.surface.dispose(this.look.theme.background);
    }
    this.replaced = this.replaced.filter((replaced) => !isDropped(replaced));
  }

  /** Leave the canvas blank for the next terminal to use it. */
  dropCanvas(): void {
    this.dropReplaced();
    this.surface?.surface.dispose(this.look.theme.background);
    this.surface = null;
    this.canvas = null;
  }

  /** The picture to draw now, on each of this view's surfaces; null when there is none. */
  paint(
    atlas: GlyphAtlas,
    backend: GpuBackend,
  ): { surface: GpuSurface; picture: Picture }[] | null {
    const { screen, canvas } = this;
    if (!this.isSized) return null;
    this.isDirty = false;
    if (!screen || !canvas) return null;
    const { cols } = screen;
    const height = screen.rows.length;
    if (atlas !== this.atlas) {
      this.atlas = atlas;
      this.stale = null;
    }
    if (!this.colors || this.colorsOf !== screen.colors) {
      this.colors = new ColorResolver(this.look.theme, screen.colors);
      this.colorsOf = screen.colors;
      this.stale = null;
    }
    let { picture } = this;
    if (!picture || picture.cols !== cols || picture.rows !== height) {
      picture = {
        cols,
        rows: height,
        metrics: atlas.metrics,
        cells: new Uint32Array(cols * height * PAINTED_WORDS),
        dirtyFrom: 0,
        dirtyTo: height,
        underlines: new Uint32Array(0),
        rects: new Uint32Array(0),
        background: 0,
      };
      this.picture = picture;
      this.stale = null;
    }
    picture.metrics = atlas.metrics;
    picture.background = this.colors.background;
    this.paintRows(picture, screen, atlas, this.colors);
    picture.rects = this.overlays(screen, atlas, this.colors);
    if (!this.surface) {
      // With its first picture, or it would show blank until then.
      sizeCanvas(canvas, this.canvasSize);
      this.surface = {
        canvasId: this.canvasId,
        surface: backend.createSurface(canvas),
        devicePixelRatio: this.look.devicePixelRatio,
      };
    }
    // One for a display with other pixels keeps what it shows until its panel has another.
    return [this.surface, ...this.replaced]
      .filter(({ devicePixelRatio }) => devicePixelRatio === this.look.devicePixelRatio)
      .map(({ surface }) => ({ surface, picture }));
  }

  private paintRows(
    picture: Picture,
    screen: ScreenState,
    atlas: GlyphAtlas,
    colors: ColorResolver,
  ): void {
    const { cols, rows: height } = picture;
    const stale = this.stale ?? Array.from({ length: height }, (_, row) => row);
    const first = this.firstLine(screen);
    const target = { cells: picture.cells, underlines: this.underlineRows };
    if (this.underlineRows.length !== height) this.underlineRows.length = height;
    let [from, to] = [height, 0];
    let hadUnderlines = false;
    const cursorRow = screen.cursorY + screen.top - first;
    const cursor = this.blockCursor(screen);
    for (const row of stale) {
      if (row >= height) continue;
      hadUnderlines ||= (this.underlineRows[row]?.length ?? 0) > 0;
      const line = first + row;
      const cells = this.rowAt(line) ?? EMPTY_ROW;
      const marks = this.marksOf(line, cols, row === cursorRow ? cursor : null);
      const order = this.look.bidiText ? computeScreenRowTransform(cells) : undefined;
      paintRow(target, cells, row, cols, atlas, colors, marks, order);
      hadUnderlines ||= this.underlineRows[row]!.length > 0;
      from = Math.min(from, row);
      to = Math.max(to, row + 1);
    }
    picture.dirtyFrom = Math.min(from, to);
    picture.dirtyTo = to;
    if (hadUnderlines) picture.underlines = new Uint32Array(this.underlineRows.flat());
    this.stale = new Set();
  }

  private marksOf(line: number, cols: number, cursor: [number, number] | null): RowMarks {
    const selection = this.selection.columnsIn(line, cols);
    const matches: [number, number][] = [];
    for (const { start, end } of this.matchesNear(line)) {
      matches.push([line === start.line ? start.column : 0, line === end.line ? end.column : cols]);
    }
    if (!selection && !cursor && matches.length === 0) return NO_MARKS;
    return { selection, matches, cursor };
  }

  /** The matches that touch a line, of the sorted list. */
  private matchesNear(line: number): readonly SearchMatch[] {
    const { matches } = this;
    let [low, high] = [0, matches.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (matches[middle]!.end.line < line) low = middle + 1;
      else high = middle;
    }
    let end = low;
    while (end < matches.length && matches[end]!.start.line <= line) end++;
    return low === end ? [] : matches.slice(low, end);
  }

  private cursorCells(screen: ScreenState): [number, number] {
    const column = Math.min(screen.cursorX, screen.cols - 1);
    const content = screen.rows[screen.cursorY]?.cells[column * CELL_WORDS] ?? 0;
    return [column, column + Math.max(1, widthOf(content))];
  }

  private get isCursorDrawn(): boolean {
    return this.wasFocused && this.isCursorOn && this.screen?.modes.isCursorHidden === false;
  }

  /** The columns of the cursor while it is a block that colors its cell. */
  private blockCursor(screen: ScreenState): [number, number] | null {
    const isBlock = this.isFocused && (screen.modes.cursorStyle ?? "block") === "block";
    return isBlock && this.isCursorDrawn ? this.cursorCells(screen) : null;
  }

  /** Everything drawn over the cells. */
  private overlays(
    screen: ScreenState,
    atlas: GlyphAtlas,
    colors: ColorResolver,
  ): Uint32Array<ArrayBuffer> {
    const { cellWidth, cellHeight } = atlas.metrics;
    const pixel = Math.max(1, Math.round(this.look.devicePixelRatio));
    const height = screen.rows.length;
    const first = this.firstLine(screen);
    const words: number[] = [];
    const rect = (x: number, y: number, width: number, tall: number, color: number) => {
      const [left, top] = [Math.max(0, x), Math.max(0, y)];
      words.push(left | (top << 16), (x + width - left) | ((y + tall - top) << 16), color);
    };
    const outline = (x: number, y: number, width: number, tall: number, color: number) => {
      rect(x, y, pixel, tall, color);
      rect(x + width - pixel, y, pixel, tall, color);
      rect(x + pixel, y, width - pixel * 2, pixel, color);
      rect(x + pixel, y + tall - pixel, width - pixel * 2, pixel, color);
    };
    for (let row = 0; row < height && this.matches.length > 0; row++) {
      for (const match of this.matchesNear(first + row)) {
        const from = first + row === match.start.line ? match.start.column : 0;
        const to = first + row === match.end.line ? match.end.column : screen.cols;
        const color = pack(
          MATCH_BACKGROUND,
          match === this.matches[this.activeMatch] ? 0xff : MATCH_OUTLINE_ALPHA,
        );
        const x = from * cellWidth - pixel;
        const width = (to - from) * cellWidth + pixel * 2;
        outline(x, row * cellHeight - pixel, width, cellHeight + pixel * 2, color);
      }
    }
    for (const { line, from, to } of this.link) {
      const row = line - first;
      if (row < 0 || row >= height) continue;
      const y = (row + 1) * cellHeight - pixel * 2;
      rect(from * cellWidth, y, (to - from) * cellWidth, pixel, pack(this.look.theme.foreground));
    }
    const cursorRow = screen.cursorY + screen.top - first;
    if (this.isCursorDrawn && cursorRow < height) {
      const [from, to] = this.cursorCells(screen);
      const [x, y] = [from * cellWidth, cursorRow * cellHeight];
      const width = (to - from) * cellWidth;
      const color = pack(colors.cursorColor);
      const style = this.isFocused ? (screen.modes.cursorStyle ?? "block") : "outline";
      if (style === "bar") rect(x, y, pixel, cellHeight, color);
      else if (style === "underline") rect(x, y + cellHeight - pixel, width, pixel, color);
      else if (style === "outline") outline(x, y, width, cellHeight, color);
    }
    this.scrollbar(screen, atlas, rect);
    return new Uint32Array(words);
  }

  private scrollbar(
    screen: ScreenState,
    { metrics }: GlyphAtlas,
    rect: (x: number, y: number, width: number, height: number, color: number) => void,
  ): void {
    const history = screen.top - screen.historyStart;
    if (!this.isScrollbarShown || history === 0) return;
    const { devicePixelRatio } = this.look;
    const track = screen.rows.length * metrics.cellHeight;
    const share = screen.rows.length / (history + screen.rows.length);
    const height = Math.round(Math.max(SCROLLBAR_MIN_HEIGHT * devicePixelRatio, track * share));
    const position = (this.firstLine(screen) - screen.historyStart) / history;
    const width = Math.round(SCROLLBAR_WIDTH * devicePixelRatio);
    const x = screen.cols * metrics.cellWidth - width;
    const y = Math.round((track - height) * position);
    rect(x, y, width, height, pack(this.look.theme.foreground, 0x55));
  }
}
