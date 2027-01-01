/**
 * Abstract VT screen engine interface (`ScreenEngine`) and its initial `@xterm/headless`
 * implementation (`XtermScreenEngine`).
 *
 * Isolating the VT core behind `ScreenEngine` lets the host swap in a native parser later (E8)
 * without touching the screen-delta protocol or the renderer. Uses only public `@xterm/headless`
 * APIs (modes, buffer cells, parser CSI/ESC/OSC hooks, onTitleChange) — zero private internals.
 */
import type { IBufferCell, IBufferLine, Terminal as HeadlessTerminal } from "@xterm/headless";

import {
  COLOR_MODE_PALETTE,
  COLOR_MODE_RGB,
  type CursorStyle,
  MODE_ALT_SCREEN,
  MODE_APP_CURSOR,
  MODE_APP_KEYPAD,
  MODE_AUTO_WRAP,
  MODE_BRACKETED_PASTE,
  MODE_FOCUS_REPORTING,
  MODE_INSERT,
  MODE_MOUSE_ANY,
  MODE_MOUSE_DRAG,
  MODE_MOUSE_SGR,
  MODE_MOUSE_VT200,
  MODE_MOUSE_X10,
  MODE_ORIGIN,
  MODE_REVERSE_VIDEO,
  MODE_SYNC_OUTPUT,
  STYLE_BLINK,
  STYLE_BOLD,
  STYLE_DIM,
  STYLE_INVERSE,
  STYLE_INVISIBLE,
  STYLE_ITALIC,
  STYLE_OVERLINE,
  STYLE_STRIKETHROUGH,
  STYLE_UNDERLINE,
  type ScreenGridState,
  type ScreenRow,
  StyleTable,
  type TerminalSearchMatch,
  clearRow,
  createEmptyRow,
  packColor,
  resizeScreenGrid,
} from "@/api/terminal-screen-protocol";

export interface ScreenSearchOptions {
  caseSensitive?: boolean;
  regex?: boolean;
  wholeWord?: boolean;
  maxMatches?: number;
}

export interface ScreenEngine {
  readonly cols: number;
  readonly rows: number;
  /** Snapshot the active viewport screen into `target` (reusing row arrays). */
  snapshotViewport(target: ScreenGridState): void;
  /** Read a slice of scrollback lines (`[startLine, startLine + count)`), with their own style table. */
  readScrollbackPage(
    startLine: number,
    count: number,
  ): { startLine: number; totalScrollbackLines: number; styles: StyleTable; rows: ScreenRow[] };
  /** Search across all scrollback + active viewport lines. */
  searchAllHistory(
    query: string,
    options?: ScreenSearchOptions,
  ): { matches: TerminalSearchMatch[]; truncated: boolean };
  dispose(): void;
}

/** Pre-allocated single-character ASCII table so reading ASCII cells allocates zero strings. */
const ASCII_CHARS: readonly string[] = Array.from({ length: 128 }, (_, i) =>
  i === 0 ? "" : String.fromCharCode(i),
);

function readCellStyle(cell: IBufferCell, styles: StyleTable): number {
  let fg = 0;
  if (!cell.isFgDefault()) {
    if (cell.isFgRGB()) fg = packColor(COLOR_MODE_RGB, cell.getFgColor());
    else if (cell.isFgPalette()) fg = packColor(COLOR_MODE_PALETTE, cell.getFgColor());
  }

  let bg = 0;
  if (!cell.isBgDefault()) {
    if (cell.isBgRGB()) bg = packColor(COLOR_MODE_RGB, cell.getBgColor());
    else if (cell.isBgPalette()) bg = packColor(COLOR_MODE_PALETTE, cell.getBgColor());
  }

  let flags = 0;
  if (cell.isBold()) flags |= STYLE_BOLD;
  if (cell.isDim()) flags |= STYLE_DIM;
  if (cell.isItalic()) flags |= STYLE_ITALIC;
  if (cell.isUnderline()) flags |= STYLE_UNDERLINE;
  if (cell.isBlink()) flags |= STYLE_BLINK;
  if (cell.isInverse()) flags |= STYLE_INVERSE;
  if (cell.isInvisible()) flags |= STYLE_INVISIBLE;
  if (cell.isStrikethrough()) flags |= STYLE_STRIKETHROUGH;
  if (cell.isOverline()) flags |= STYLE_OVERLINE;

  return styles.intern(fg, bg, flags);
}

function readBufferLine(
  line: IBufferLine | undefined,
  cols: number,
  target: ScreenRow,
  styles: StyleTable,
  workCell: IBufferCell,
): void {
  if (!line) {
    clearRow(target);
    return;
  }
  target.isWrapped = line.isWrapped;
  const lineLen = Math.min(cols, line.length);
  const chars = target.chars;
  const widths = target.widths;
  const rowStyles = target.styles;
  for (let x = 0; x < lineLen; x++) {
    const cell = line.getCell(x, workCell);
    if (!cell) {
      chars[x] = "";
      widths[x] = 1;
      rowStyles[x] = 0;
      continue;
    }
    const code = cell.getCode();
    if (code === 0) {
      chars[x] = "";
      widths[x] = cell.getWidth();
      rowStyles[x] = cell.isAttributeDefault() ? 0 : readCellStyle(cell, styles);
      continue;
    }
    if (code >= 0x20 && code < 0x7f) {
      chars[x] = ASCII_CHARS[code]!;
      widths[x] = 1;
    } else {
      chars[x] = cell.getChars();
      widths[x] = cell.getWidth();
    }
    rowStyles[x] = cell.isAttributeDefault() ? 0 : readCellStyle(cell, styles);
  }
  for (let x = lineLen; x < cols; x++) {
    chars[x] = "";
    widths[x] = 1;
    rowStyles[x] = 0;
  }
}

/**
 * Wraps an existing `@xterm/headless` instance to extract screen snapshots, scrollback pages, and
 * full-history search results using only public APIs.
 */
export class XtermScreenEngine implements ScreenEngine {
  private cursorVisible = true;
  private cursorStyle: CursorStyle = "block";
  private cursorBlink = true;
  private sgrMouse = false;
  private reverseVideo = false;
  private title = "";
  private scrollbackVersion = 0;
  private lastScrollbackBaseY = 0;
  private lastScrollbackLine0: unknown = null;
  private lastScrollbackLine0Text = "";
  private readonly disposables: { dispose(): void }[] = [];
  private readonly workCell: IBufferCell;

  constructor(private readonly emulator: HeadlessTerminal) {
    this.workCell = emulator.buffer.normal.getNullCell();

    // Track title changes via public event
    this.disposables.push(
      emulator.onTitleChange((nextTitle) => {
        this.title = nextTitle;
      }),
    );

    // Track DEC private modes not exposed on `emulator.modes`:
    // ?25 (DECTCEM cursor visible), ?1006 (SGR mouse), ?5 (DECSCNM reverse video), ?12 (cursor blink)
    this.disposables.push(
      emulator.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
        for (const p of params) {
          if (typeof p !== "number") continue;
          if (p === 25) this.cursorVisible = true;
          else if (p === 12) this.cursorBlink = true;
          else if (p === 1006) this.sgrMouse = true;
          else if (p === 5) this.reverseVideo = true;
        }
        return false;
      }),
    );
    this.disposables.push(
      emulator.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
        for (const p of params) {
          if (typeof p !== "number") continue;
          if (p === 25) this.cursorVisible = false;
          else if (p === 12) this.cursorBlink = false;
          else if (p === 1006) this.sgrMouse = false;
          else if (p === 5) this.reverseVideo = false;
        }
        return false;
      }),
    );

    // DECSCUSR (CSI Ps SP q) cursor style + blink
    this.disposables.push(
      emulator.parser.registerCsiHandler({ intermediates: " ", final: "q" }, (params) => {
        const ps = typeof params[0] === "number" ? params[0] : 0;
        switch (ps) {
          case 0:
          case 1:
            this.cursorStyle = "block";
            this.cursorBlink = true;
            break;
          case 2:
            this.cursorStyle = "block";
            this.cursorBlink = false;
            break;
          case 3:
            this.cursorStyle = "underline";
            this.cursorBlink = true;
            break;
          case 4:
            this.cursorStyle = "underline";
            this.cursorBlink = false;
            break;
          case 5:
            this.cursorStyle = "bar";
            this.cursorBlink = true;
            break;
          case 6:
            this.cursorStyle = "bar";
            this.cursorBlink = false;
            break;
          default:
            break;
        }
        return false;
      }),
    );

    // RIS (ESC c) full reset restores default cursor/modes and invalidates cached scrollback
    this.disposables.push(
      emulator.parser.registerEscHandler({ final: "c" }, () => {
        this.cursorVisible = true;
        this.cursorStyle = "block";
        this.cursorBlink = true;
        this.sgrMouse = false;
        this.reverseVideo = false;
        this.title = "";
        this.scrollbackVersion = (this.scrollbackVersion + 1) >>> 0;
        this.lastScrollbackBaseY = 0;
        this.lastScrollbackLine0 = null;
        this.lastScrollbackLine0Text = "";
        return false;
      }),
    );
  }

  get cols(): number {
    return this.emulator.cols;
  }

  get rows(): number {
    return this.emulator.rows;
  }

  snapshotViewport(target: ScreenGridState): void {
    const cols = this.emulator.cols;
    const rows = this.emulator.rows;
    resizeScreenGrid(target, cols, rows);

    const buf = this.emulator.buffer.active;
    const baseY = buf.baseY;
    for (let y = 0; y < rows; y++) {
      readBufferLine(buf.getLine(baseY + y), cols, target.lines[y]!, target.styles, this.workCell);
    }

    const sbLen = buf.type === "alternate" ? 0 : baseY;
    if (buf.type !== "alternate") {
      // Detect both `ESC[3J` clears and circular-buffer eviction at the scrollback cap:
      // either shrinks `baseY` or replaces the line at absolute index 0.
      const line0 = sbLen > 0 ? buf.getLine(0) : null;
      const line0Text = line0 ? line0.translateToString(true) : "";
      if (
        sbLen < this.lastScrollbackBaseY ||
        (sbLen > 0 &&
          (line0 !== this.lastScrollbackLine0 || line0Text !== this.lastScrollbackLine0Text))
      ) {
        this.scrollbackVersion = (this.scrollbackVersion + 1) >>> 0;
      }
      this.lastScrollbackBaseY = sbLen;
      this.lastScrollbackLine0 = line0;
      this.lastScrollbackLine0Text = line0Text;
    }
    target.scrollbackLength = sbLen;
    target.scrollbackVersion = this.scrollbackVersion;
    target.cursorX = buf.cursorX;
    target.cursorY = buf.cursorY;
    target.cursorVisible = this.cursorVisible;
    target.cursorStyle = this.cursorStyle;
    target.cursorBlink = this.cursorBlink;
    target.title = this.title;
    target.modes = this.readModeMask(buf.type === "alternate");
  }

  readScrollbackPage(
    startLine: number,
    count: number,
  ): { startLine: number; totalScrollbackLines: number; styles: StyleTable; rows: ScreenRow[] } {
    const buf = this.emulator.buffer.active;
    const total = buf.type === "alternate" ? 0 : buf.baseY;
    const clampedStart = Math.max(0, Math.min(startLine, total));
    const clampedCount = Math.max(0, Math.min(count, total - clampedStart));
    const cols = this.emulator.cols;
    // Use a self-contained style table for the page so pages are independently cacheable
    const pageStyles = new StyleTable();
    const rows: ScreenRow[] = [];
    for (let i = 0; i < clampedCount; i++) {
      const row = createEmptyRow(cols);
      readBufferLine(buf.getLine(clampedStart + i), cols, row, pageStyles, this.workCell);
      rows.push(row);
    }
    return { startLine: clampedStart, totalScrollbackLines: total, styles: pageStyles, rows };
  }

  searchAllHistory(
    query: string,
    options: ScreenSearchOptions = {},
  ): { matches: TerminalSearchMatch[]; truncated: boolean } {
    if (!query) return { matches: [], truncated: false };
    const maxMatches = options.maxMatches ?? 1000;
    const buf = this.emulator.buffer.active;
    const totalLines = buf.length;
    const matches: TerminalSearchMatch[] = [];
    let truncated = false;

    let pattern: RegExp;
    try {
      const raw = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const src = options.wholeWord ? `\\b${raw}\\b` : raw;
      pattern = new RegExp(src, options.caseSensitive ? "g" : "gi");
    } catch {
      return { matches: [], truncated: false };
    }

    for (let lineIdx = 0; lineIdx < totalLines; lineIdx++) {
      const line = buf.getLine(lineIdx);
      if (!line) continue;
      const text = line.translateToString(true);
      if (!text) continue;
      pattern.lastIndex = 0;
      let m = pattern.exec(text);
      while (m !== null) {
        const matchLen = m[0].length;
        if (matchLen === 0) {
          pattern.lastIndex++;
        } else {
          matches.push({ line: lineIdx, col: m.index, length: matchLen });
          if (matches.length >= maxMatches) {
            truncated = true;
            return { matches, truncated };
          }
        }
        m = pattern.exec(text);
      }
    }

    return { matches, truncated };
  }

  private readModeMask(isAltScreen: boolean): number {
    const m = this.emulator.modes;
    let mask = 0;
    if (m.applicationCursorKeysMode) mask |= MODE_APP_CURSOR;
    if (m.applicationKeypadMode) mask |= MODE_APP_KEYPAD;
    if (m.bracketedPasteMode) mask |= MODE_BRACKETED_PASTE;
    if (m.mouseTrackingMode === "x10") mask |= MODE_MOUSE_X10;
    else if (m.mouseTrackingMode === "vt200") mask |= MODE_MOUSE_VT200;
    else if (m.mouseTrackingMode === "drag") mask |= MODE_MOUSE_DRAG;
    else if (m.mouseTrackingMode === "any") mask |= MODE_MOUSE_ANY;
    if (this.sgrMouse) mask |= MODE_MOUSE_SGR;
    if (m.sendFocusMode) mask |= MODE_FOCUS_REPORTING;
    if (m.wraparoundMode) mask |= MODE_AUTO_WRAP;
    if (m.insertMode) mask |= MODE_INSERT;
    if (m.originMode) mask |= MODE_ORIGIN;
    if (this.reverseVideo) mask |= MODE_REVERSE_VIDEO;
    if (isAltScreen) mask |= MODE_ALT_SCREEN;
    if (m.synchronizedOutputMode) mask |= MODE_SYNC_OUTPUT;
    return mask >>> 0;
  }

  dispose(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables.length = 0;
  }
}
