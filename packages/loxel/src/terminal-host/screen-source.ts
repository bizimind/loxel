/**
 * Reads a session's screen out of its emulator, `@xterm/headless`. Its public API builds an object
 * for every cell, so this reads the emulator's own buffers, and is the only place that knows their
 * shape: a different emulator needs only another `ScreenSource`. xterm.js is pinned, and
 * `emulatorInternals` fails at once if an update changes what is read here.
 */
import type { Terminal as HeadlessTerminal } from "@xterm/headless";

import { DEFAULT_MODES, type ScreenModes, type ScreenState } from "@/terminal-screen/screen-model";
import {
  BG,
  CELL_WORDS,
  CODEPOINT_MASK,
  type ExtendedCell,
  IS_COMBINED,
  isSameExtended,
  rowChecksum,
  type ScreenRow,
  widthOf,
} from "@/terminal-screen/screen-row";
import {
  findInLine,
  type LogicalLine,
  MAX_MATCHES,
  RangeText,
  type SearchMatch,
  type SearchQuery,
  type SearchResult,
  type TextRange,
} from "@/terminal-screen/screen-text";

/** How long a search may hold up the other sessions at a time, and every how many rows it looks. */
const SLICE_MS = 4;
const ROWS_A_CHECK = 64;
const SPACE = 0x20;
/**
 * Versions start at a random number, so that a renderer's version of an earlier session, or of
 * another host's, does not pass for one of this. It stays within three bytes as sent.
 */
const FIRST_VERSION_BELOW = 1 << 20;

/** A row as captured: never changed again, so the screens it stays on share it. */
export interface CapturedRow extends ScreenRow {
  readonly checksum: number;
}

export interface CapturedScreen extends ScreenState {
  rows: readonly CapturedRow[];
}

// What is read of xterm.js 6's internals (src/common/, MIT).

interface EmulatorEvent<T> {
  (listener: (value: T) => void): { dispose(): void };
}
interface EmulatorLine {
  _data: Uint32Array;
  _combined: Record<number, string | undefined>;
  _extendedAttrs: Record<number, { ext: number; urlId: number } | undefined>;
  isWrapped: boolean;
  length: number;
}
interface EmulatorBuffer {
  x: number;
  y: number;
  ybase: number;
  lines: {
    length: number;
    get(index: number): EmulatorLine | undefined;
    onTrim: EmulatorEvent<number>;
  };
}
interface EmulatorInternals {
  buffers: {
    active: EmulatorBuffer;
    normal: EmulatorBuffer;
    onBufferActivate: EmulatorEvent<unknown>;
  };
  coreService: {
    isCursorHidden: boolean;
    modes: { insertMode: boolean };
    decPrivateModes: {
      applicationCursorKeys: boolean;
      applicationKeypad: boolean;
      bracketedPasteMode: boolean;
      cursorBlink: boolean | undefined;
      cursorStyle: "block" | "underline" | "bar" | undefined;
      origin: boolean;
      reverseWraparound: boolean;
      sendFocus: boolean;
      synchronizedOutput: boolean;
      wraparound: boolean;
    };
  };
  coreMouseService: { _activeProtocol: string; _activeEncoding: string };
  _oscLinkService: { getLinkData(id: number): { uri: string } | undefined };
  _inputHandler: {
    onColor: EmulatorEvent<readonly ColorRequest[]>;
    _parser: { reset(): void };
    /** `keepsProtected` leaves cells alone that the program protected. */
    eraseInLine(params: EmulatorParams, keepsProtected: boolean): boolean;
    eraseInDisplay(params: EmulatorParams, keepsProtected: boolean): boolean;
  };
  _writeBuffer: {
    writeSync(data: Uint8Array): void;
    _isSyncWriting: boolean;
    _callbacks: ((() => void) | undefined)[];
  };
}
interface EmulatorParams {
  params: number[];
}
/** What a program asked of a color: 0 reports it, 1 sets it, 2 restores it (all, without one). */
interface ColorRequest {
  type: 0 | 1 | 2;
  index?: number;
  color?: readonly [number, number, number];
}

const TRACKING: Record<string, ScreenModes["mouseTracking"]> = {
  NONE: "none",
  X10: "x10",
  VT200: "vt200",
  DRAG: "drag",
  ANY: "any",
};
const ENCODING: Record<string, ScreenModes["mouseEncoding"]> = {
  DEFAULT: "default",
  SGR: "sgr",
  SGR_PIXELS: "sgr-pixels",
};

function emulatorInternals(emulator: HeadlessTerminal): EmulatorInternals {
  const core = (emulator as unknown as { _core?: Partial<EmulatorInternals> })._core;
  const line = core?.buffers?.active.lines.get(0);
  if (
    !core?.buffers ||
    !core.coreService ||
    !core.coreMouseService ||
    !core._oscLinkService ||
    !core._inputHandler?.onColor ||
    !core._writeBuffer ||
    !(line?._data instanceof Uint32Array) ||
    line._data.length < emulator.cols * CELL_WORDS
  ) {
    throw new Error("This version of @xterm/headless is laid out differently; update ScreenSource");
  }
  return core as EmulatorInternals;
}

export class ScreenSource {
  private readonly core: EmulatorInternals;
  private readonly disposables: { dispose(): void }[] = [];
  private normal: EmulatorBuffer;
  private trimListener: { dispose(): void };
  /** Lines of the normal screen dropped from the start of its history. */
  private trimmed = 0;
  private generation = 0;
  private title = "";
  private readonly colors = new Map<number, number>();
  private latest: CapturedScreen | null = null;
  private nextVersion = Math.floor(Math.random() * FIRST_VERSION_BELOW);

  constructor(
    private readonly emulator: HeadlessTerminal,
    /** A program asked for a color it can also set, by its number (`SPECIAL_COLORS`). */
    private readonly onColorQuery: (index: number, override: number | undefined) => void,
  ) {
    this.core = emulatorInternals(emulator);
    this.normal = this.core.buffers.normal;
    this.trimListener = this.countTrimmed();
    this.disposables.push(
      // A reset replaces the buffers.
      this.core.buffers.onBufferActivate(() => this.followNormalBuffer()),
      this.core._inputHandler.onColor((requests) => this.onColorRequests(requests)),
      ...[undefined, "?"].map((prefix) =>
        emulator.parser.registerCsiHandler(
          { final: "J", ...(prefix ? { prefix } : {}) },
          ([mode]) => mode === 1 && this.eraseAbove(prefix === "?"),
        ),
      ),
      emulator.onTitleChange((title) => {
        this.title = title;
      }),
    );
  }

  dispose(): void {
    this.trimListener.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }

  private countTrimmed(): { dispose(): void } {
    return this.normal.lines.onTrim((count) => {
      this.trimmed += count;
    });
  }

  private followNormalBuffer(): void {
    const { normal } = this.core.buffers;
    if (normal === this.normal) return;
    this.trimListener.dispose();
    this.normal = normal;
    this.trimListener = this.countTrimmed();
    this.renumber();
    this.colors.clear();
  }

  /** The lines were laid out again: their old numbers mean nothing. */
  renumber(): void {
    this.generation++;
    this.trimmed = 0;
  }

  /** Whether the program is in the middle of drawing a frame (synchronized output). */
  get isMidFrame(): boolean {
    return this.core.coreService.decPrivateModes.synchronizedOutput;
  }

  /** How many rows of the screen have any text. */
  get filledRows(): number {
    const { active } = this.core.buffers;
    let filled = 0;
    for (let y = 0; y < this.emulator.rows; y++) {
      const data = active.lines.get(active.ybase + y)?._data ?? [];
      const end = this.emulator.cols * CELL_WORDS;
      for (let word = 0; word < end; word += CELL_WORDS) {
        const content = data[word]! & (CODEPOINT_MASK | IS_COMBINED);
        if (content === 0 || content === SPACE) continue;
        filled++;
        break;
      }
    }
    return filled;
  }

  /** Whether the program will draw its screen again at another size. */
  get isDrawnByProgram(): boolean {
    const { buffers, coreService } = this.core;
    return buffers.active !== this.normal || coreService.isCursorHidden;
  }

  /**
   * Erase the screen up to the cursor, where the cursor is at the end of the last line there is:
   * xterm.js then looks for the line after it, and throws. Returns false where xterm.js can do it.
   */
  private eraseAbove(keepsProtected: boolean): boolean {
    const { active } = this.core.buffers;
    const { _inputHandler: handler } = this.core;
    const isLastLine = !active.lines.get(active.ybase + active.y + 1);
    if (!isLastLine || active.x + 1 < this.emulator.cols) return false;
    const { y } = active;
    handler.eraseInLine({ params: [1] }, keepsProtected);
    if (y > 0) {
      active.y = y - 1;
      handler.eraseInDisplay({ params: [1] }, keepsProtected);
      active.y = y;
    }
    return true;
  }

  /**
   * Parse output now, with whatever still waits in the emulator's queue before it. Should the
   * emulator throw, the rest of the chunk it threw on is lost, and it goes on with what follows.
   */
  parse(data: Uint8Array): void {
    const queue = this.core._writeBuffer;
    try {
      queue.writeSync(data);
    } catch (error) {
      // Left set, it would take every later write for one made from inside the parser.
      queue._isSyncWriting = false;
      // The chunk is gone from the queue, and whoever waits for it must hear: each later chunk
      // would be taken for the one before it.
      queue._callbacks.shift()?.();
      // And it still is in the middle of the sequence it threw on.
      this.core._inputHandler._parser.reset();
      throw error;
    }
  }

  /** The screen as it is now: the last capture itself when nothing changed since. */
  capture(): CapturedScreen {
    const { active } = this.core.buffers;
    const { cols, rows: height } = this.emulator;
    const before = this.latest;
    const isAlternate = active !== this.normal;
    const top = this.trimmed + this.normal.ybase;
    const historyStart = isAlternate ? top : this.trimmed;
    const comparable = before?.cols === cols ? before : null;
    // Lines that scrolled keep their numbers, so look for each where its number was.
    const shift =
      comparable && !isAlternate && comparable.generation === this.generation
        ? top - comparable.top
        : 0;
    let bySum: Map<number, CapturedRow> | null = null;
    let isSame = comparable?.rows.length === height && shift === 0;
    const rows: CapturedRow[] = [];
    for (let y = 0; y < height; y++) {
      const line = active.lines.get(active.ybase + y);
      if (!line) throw new Error(`The emulator has no line ${y} of ${height}`);
      const expected = comparable?.rows[y + shift];
      if (expected && this.isUnchanged(line, expected, cols)) {
        rows.push(expected);
        continue;
      }
      isSame = false;
      const row = this.captureLine(line, cols);
      // A repaint can move rows too. Their old objects say so to the encoder.
      if (comparable) {
        bySum ??= new Map(comparable.rows.map((old) => [old.checksum, old]));
        const twin = bySum.get(row.checksum);
        rows.push(twin && this.isUnchanged(line, twin, cols) ? twin : row);
      } else rows.push(row);
    }
    const cursorX = active.x;
    const cursorY = active.y;
    const modes = this.modes(isAlternate);
    if (
      before &&
      isSame &&
      before.cursorX === cursorX &&
      before.cursorY === cursorY &&
      before.title === this.title &&
      before.top === top &&
      before.historyStart === historyStart &&
      before.generation === this.generation &&
      isSameModes(before.modes, modes) &&
      isSameMap(before.colors, this.colors)
    ) {
      return before;
    }
    this.latest = {
      version: this.nextVersion++,
      cols,
      rows,
      cursorX,
      cursorY,
      modes: before && isSameModes(before.modes, modes) ? before.modes : modes,
      title: this.title,
      historyStart,
      top,
      generation: this.generation,
      colors:
        before && isSameMap(before.colors, this.colors) ? before.colors : new Map(this.colors),
    };
    return this.latest;
  }

  /** The numbers of the lines kept of the normal screen, history and screen, end excluded. */
  get lines(): { generation: number; first: number; end: number } {
    return {
      generation: this.generation,
      first: this.trimmed,
      end: this.trimmed + this.normal.lines.length,
    };
  }

  /** Lines of the normal screen by number, those it still has. */
  readLines(first: number, count: number): { first: number; rows: ScreenRow[] } {
    const { lines } = this.normal;
    const start = Math.max(0, first - this.trimmed);
    const end = Math.min(lines.length, first - this.trimmed + count);
    const rows: ScreenRow[] = [];
    for (let index = start; index < end; index++) {
      rows.push(this.captureLine(lines.get(index)!, this.emulator.cols));
    }
    return { first: start + this.trimmed, rows };
  }

  /** A line of the normal screen by its number, or null for one it does not have. */
  readLine(number: number): ScreenRow | null {
    const line = this.normal.lines.get(number - this.trimmed);
    return line ? this.captureLine(line, this.emulator.cols) : null;
  }

  /**
   * The line that starts at `number`, with the rows it wraps onto, as text; and the number of the
   * one after it. Null past the last line.
   */
  readLogicalLine(number: number): { logical: LogicalLine; next: number } | null {
    const { lines } = this.normal;
    const logical: LogicalLine = { line: number, text: "", cells: [] };
    let next = number;
    for (;;) {
      const line = lines.get(next - this.trimmed);
      if (!line || (next > number && !line.isWrapped)) break;
      const isContinued = lines.get(next + 1 - this.trimmed)?.isWrapped ?? false;
      appendLineText(logical, line, next, this.emulator.cols, isContinued);
      next++;
    }
    return next === number ? null : { logical, next };
  }

  /**
   * Every match in the history and on the screen, or on the alternate screen while that is shown.
   * Pauses between slices, so that a long history does not hold up the other sessions.
   */
  async search(query: SearchQuery, pause: () => Promise<void>): Promise<SearchResult> {
    const { active } = this.core.buffers;
    const { generation } = this;
    const matches: SearchMatch[] = [];
    if (active !== this.normal) {
      const top = this.trimmed + this.normal.ybase;
      for (let y = 0; y < this.emulator.rows; y++) {
        const logical: LogicalLine = { line: top + y, text: "", cells: [] };
        const line = active.lines.get(active.ybase + y);
        if (line) appendLineText(logical, line, top + y, this.emulator.cols, false);
        findInLine(logical, query, matches);
      }
      return { generation, matches };
    }
    let sliceStart = performance.now();
    let next = this.trimmed;
    let checkedAt = next;
    while (matches.length < MAX_MATCHES && this.generation === generation) {
      const found = this.readLogicalLine(Math.max(next, this.trimmed));
      if (!found) break;
      findInLine(found.logical, query, matches);
      ({ next } = found);
      if (next - checkedAt < ROWS_A_CHECK) continue;
      checkedAt = next;
      if (performance.now() - sliceStart > SLICE_MS) {
        await pause();
        sliceStart = performance.now();
      }
    }
    return { generation, matches };
  }

  /** The text of a range of the normal screen, pausing as `search` does. */
  async readText(range: TextRange, pause: () => Promise<void>): Promise<string> {
    const { generation } = this;
    const { first, end } = this.lines;
    const last = Math.min(range.end.line, end - 1);
    const start = range.start.line < first ? { line: first, column: 0 } : range.start;
    const stop = last < range.end.line ? { line: last, column: this.emulator.cols } : range.end;
    const text = new RangeText({ ...range, start, end: stop });
    let sliceStart = performance.now();
    for (let line = start.line; line <= last && this.generation === generation; line++) {
      text.add(line, this.readLine(line));
      if (line % ROWS_A_CHECK !== 0 || performance.now() - sliceStart <= SLICE_MS) continue;
      await pause();
      sliceStart = performance.now();
    }
    return text.take();
  }

  private isUnchanged(line: EmulatorLine, row: CapturedRow, cols: number): boolean {
    const { _data: data } = line;
    const { cells } = row;
    if (line.isWrapped !== row.isWrapped) return false;
    const words = cols * CELL_WORDS;
    for (let word = 0; word < words; word++) if (data[word] !== cells[word]) return false;
    if (row.combined) {
      for (const [column, text] of row.combined) {
        if ((line._combined[column] ?? "") !== text) return false;
      }
    }
    if (row.extended) {
      for (const [column, extended] of row.extended) {
        if (!isSameExtended(this.extendedCell(line, column), extended)) return false;
      }
    }
    return true;
  }

  private captureLine(line: EmulatorLine, cols: number): CapturedRow {
    // The array may be longer than the line, after the terminal got narrower.
    const cells = line._data.slice(0, cols * CELL_WORDS);
    let combined: Map<number, string> | null = null;
    let extended: Map<number, ExtendedCell> | null = null;
    for (let column = 0, word = 0; column < cols; column++, word += CELL_WORDS) {
      if (cells[word]! & IS_COMBINED) {
        (combined ??= new Map()).set(column, line._combined[column] ?? "");
      }
      if (cells[word + 2]! & BG.extended) {
        (extended ??= new Map()).set(column, this.extendedCell(line, column));
      }
    }
    const row: ScreenRow = { cells, combined, extended, isWrapped: line.isWrapped };
    return { ...row, checksum: rowChecksum(row) };
  }

  private extendedCell(line: EmulatorLine, column: number): ExtendedCell {
    const attributes = line._extendedAttrs[column];
    if (!attributes) return { underline: 0, link: null };
    const { ext, urlId } = attributes;
    const uri = urlId ? this.core._oscLinkService.getLinkData(urlId)?.uri : undefined;
    return { underline: ext >>> 0, link: uri === undefined ? null : { id: urlId, uri } };
  }

  private modes(isAlternate: boolean): ScreenModes {
    const { isCursorHidden, modes, decPrivateModes: dec } = this.core.coreService;
    const { _activeProtocol: protocol, _activeEncoding: encoding } = this.core.coreMouseService;
    return {
      ...DEFAULT_MODES,
      isAlternate,
      applicationCursorKeys: dec.applicationCursorKeys,
      applicationKeypad: dec.applicationKeypad,
      bracketedPaste: dec.bracketedPasteMode,
      origin: dec.origin,
      reverseWraparound: dec.reverseWraparound,
      reportsFocus: dec.sendFocus,
      wraparound: dec.wraparound,
      insert: modes.insertMode,
      isCursorHidden,
      cursorStyle: dec.cursorStyle ?? null,
      cursorBlink: dec.cursorBlink ?? null,
      mouseTracking: TRACKING[protocol] ?? "none",
      mouseEncoding: ENCODING[encoding] ?? "default",
    };
  }

  private onColorRequests(requests: readonly ColorRequest[]): void {
    for (const { type, index, color } of requests) {
      if (type === 0 && index !== undefined) this.onColorQuery(index, this.colors.get(index));
      else if (type === 1 && index !== undefined && color) {
        this.colors.set(index, (color[0] << 16) | (color[1] << 8) | color[2]);
      } else if (type === 2) {
        if (index === undefined) {
          // Every color of the palette, and none of the special ones after it.
          for (const known of [...this.colors.keys()]) if (known < 256) this.colors.delete(known);
        } else this.colors.delete(index);
      }
    }
  }
}

function isSameModes(a: ScreenModes, b: ScreenModes): boolean {
  if (a === b) return true;
  for (const key of Object.keys(a) as (keyof ScreenModes)[]) if (a[key] !== b[key]) return false;
  return true;
}

const isSameMap = (a: ReadonlyMap<number, number>, b: ReadonlyMap<number, number>): boolean =>
  a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

/**
 * Add a line's text to a logical line. Empty cells at its end are left out, unless the text goes on
 * in the next line.
 */
function appendLineText(
  logical: LogicalLine,
  line: EmulatorLine,
  number: number,
  cols: number,
  isContinued: boolean,
): void {
  const { _data: data, _combined: combined } = line;
  const hasText = (column: number) =>
    (data[column * CELL_WORDS]! & (CODEPOINT_MASK | IS_COMBINED)) !== 0;
  let end = cols;
  if (!isContinued) while (end > 0 && !hasText(end - 1)) end--;
  for (let column = 0; column < end; column++) {
    const content = data[column * CELL_WORDS]!;
    // The second half of a wide character.
    if (widthOf(content) === 0 && !hasText(column)) continue;
    const code = content & CODEPOINT_MASK;
    let char = " ";
    if (content & IS_COMBINED) char = combined[column] ?? "";
    else if (code !== 0) char = String.fromCodePoint(code);
    logical.text += char;
    for (let unit = 0; unit < char.length; unit++) logical.cells.push({ line: number, column });
  }
}
