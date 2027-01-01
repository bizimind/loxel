/**
 * Shared screen-streaming protocol between the terminal host, the server, and the window render
 * worker. Zero internal imports so `src/terminal-host/`, `src/server/`, and `src/components/` can
 * all import it without crossing module boundaries.
 *
 * Wire format:
 * - Screen frame (binary, type 0x03):
 *   [0x03][terminalId: 36 ASCII bytes][payload]
 *   where payload carries rev, baseRev (0 = full snapshot, > 0 = delta), screen metadata, newly
 *   interned styles, optional scroll-region shifts, and damaged rows as styled runs (plain ASCII,
 *   RLE repeats, or explicit Unicode/wide cells).
 * - Scrollback page & search results: JSON or binary with the same interned style + row run format.
 */

export const BIN_MSG_SCREEN_FRAME = 0x03;
export const SCREEN_FRAME_HEADER_SIZE = 1 + 36;

export type SubscriptionTier = "focused" | "visible" | "recently_hidden" | "long_hidden";

export type CursorStyle = "block" | "underline" | "bar";

export const CURSOR_STYLE_TO_BYTE: Record<CursorStyle, number> = { block: 0, underline: 1, bar: 2 };

export const BYTE_TO_CURSOR_STYLE: readonly CursorStyle[] = ["block", "underline", "bar"];

// --- Mode bitmask constants ---
export const MODE_APP_CURSOR = 1 << 0;
export const MODE_APP_KEYPAD = 1 << 1;
export const MODE_BRACKETED_PASTE = 1 << 2;
export const MODE_MOUSE_X10 = 1 << 3;
export const MODE_MOUSE_VT200 = 1 << 4;
export const MODE_MOUSE_DRAG = 1 << 5;
export const MODE_MOUSE_ANY = 1 << 6;
export const MODE_MOUSE_SGR = 1 << 7;
export const MODE_FOCUS_REPORTING = 1 << 8;
export const MODE_AUTO_WRAP = 1 << 9;
export const MODE_INSERT = 1 << 10;
export const MODE_ORIGIN = 1 << 11;
export const MODE_REVERSE_VIDEO = 1 << 12;
export const MODE_ALT_SCREEN = 1 << 13;
export const MODE_SYNC_OUTPUT = 1 << 14;

// --- Color packing: (mode << 24) | value ---
export const COLOR_MODE_DEFAULT = 0;
export const COLOR_MODE_PALETTE = 1;
export const COLOR_MODE_RGB = 2;

export function packColor(mode: number, value: number): number {
  return (((mode & 0x3) << 24) | (value & 0xffffff)) >>> 0;
}

export function unpackColorMode(packed: number): number {
  return (packed >>> 24) & 0x3;
}

export function unpackColorValue(packed: number): number {
  return packed & 0xffffff;
}

// --- Style attribute flags ---
export const STYLE_BOLD = 1 << 0;
export const STYLE_DIM = 1 << 1;
export const STYLE_ITALIC = 1 << 2;
export const STYLE_UNDERLINE = 1 << 3;
export const STYLE_BLINK = 1 << 4;
export const STYLE_INVERSE = 1 << 5;
export const STYLE_INVISIBLE = 1 << 6;
export const STYLE_STRIKETHROUGH = 1 << 7;
export const STYLE_OVERLINE = 1 << 8;
// Bits 9..11: underline style (0=none/single, 1=single, 2=double, 3=curly, 4=dotted, 5=dashed)
export const STYLE_UNDERLINE_STYLE_SHIFT = 9;
export const STYLE_UNDERLINE_STYLE_MASK = 0x7 << STYLE_UNDERLINE_STYLE_SHIFT;

export interface StyleEntry {
  fg: number;
  bg: number;
  flags: number;
}

export const DEFAULT_STYLE: StyleEntry = { fg: 0, bg: 0, flags: 0 };

/**
 * Interned style table mapping (fg, bg, flags) -> compact u16 styleId.
 * Style 0 is always DEFAULT_STYLE. Uses a 1-entry hot cache (adjacent terminal cells share styles
 * >90% of the time) and nested numeric maps so interning allocates zero strings.
 */
export class StyleTable {
  readonly entries: StyleEntry[] = [{ ...DEFAULT_STYLE }];
  private readonly byFg = new Map<number, Map<number, Map<number, number>>>();
  private lastFg = 0;
  private lastBg = 0;
  private lastFlags = 0;
  private lastId = 0;

  intern(fg: number, bg: number, flags: number): number {
    if (fg === 0 && bg === 0 && flags === 0) return 0;
    if (fg === this.lastFg && bg === this.lastBg && flags === this.lastFlags) {
      return this.lastId;
    }
    let byBg = this.byFg.get(fg);
    if (!byBg) {
      byBg = new Map();
      this.byFg.set(fg, byBg);
    }
    let byFlags = byBg.get(bg);
    if (!byFlags) {
      byFlags = new Map();
      byBg.set(bg, byFlags);
    }
    let id = byFlags.get(flags);
    if (id === undefined) {
      id = this.entries.length;
      if (id >= 65535) return 0;
      this.entries.push({ fg, bg, flags });
      byFlags.set(flags, id);
    }
    this.lastFg = fg;
    this.lastBg = bg;
    this.lastFlags = flags;
    this.lastId = id;
    return id;
  }

  get(id: number): StyleEntry {
    return this.entries[id] ?? DEFAULT_STYLE;
  }

  reset(): void {
    this.entries.length = 1;
    this.byFg.clear();
    this.lastFg = 0;
    this.lastBg = 0;
    this.lastFlags = 0;
    this.lastId = 0;
  }

  clone(): StyleTable {
    const copy = new StyleTable();
    for (let i = 1; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      copy.intern(e.fg, e.bg, e.flags);
    }
    return copy;
  }
}

export interface ScreenCell {
  chars: string;
  width: number;
  styleId: number;
}

export interface ScreenRow {
  isWrapped: boolean;
  /** Length === grid.cols. */
  chars: string[];
  /** Cell display width: 0 (spacer after wide char), 1 (normal), 2 (wide). */
  widths: Uint8Array;
  /** Interned styleId into grid.styles. */
  styles: Uint16Array;
}

export const MAX_SCREEN_COLS = 1000;
export const MAX_SCREEN_ROWS = 500;
const MAX_STYLES_PER_FRAME = 16384;
const MAX_SCROLLBACK_ROWS_PER_PAGE = 2000;

export function createEmptyRow(cols: number): ScreenRow {
  const safeCols = Math.max(0, Math.min(MAX_SCREEN_COLS, Math.trunc(cols)));
  const chars = new Array<string>(safeCols);
  chars.fill("");
  const widths = new Uint8Array(safeCols);
  widths.fill(1);
  const styles = new Uint16Array(safeCols);
  return { isWrapped: false, chars, widths, styles };
}

export function clearRow(row: ScreenRow): void {
  row.isWrapped = false;
  row.chars.fill("");
  row.widths.fill(1);
  row.styles.fill(0);
}

export function copyRow(dst: ScreenRow, src: ScreenRow): void {
  dst.isWrapped = src.isWrapped;
  const n = Math.min(dst.chars.length, src.chars.length);
  for (let i = 0; i < n; i++) {
    dst.chars[i] = src.chars[i]!;
  }
  for (let i = n; i < dst.chars.length; i++) {
    dst.chars[i] = "";
  }
  dst.widths.fill(1);
  dst.widths.set(src.widths.subarray(0, n));
  dst.styles.fill(0);
  dst.styles.set(src.styles.subarray(0, n));
}

export interface ScreenGridState {
  cols: number;
  rows: number;
  scrollbackLength: number;
  /** Monotonic version incremented whenever scrollback line 0 changes (clear/reset/eviction). */
  scrollbackVersion: number;
  cursorX: number;
  cursorY: number;
  cursorVisible: boolean;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  modes: number;
  title: string;
  styles: StyleTable;
  lines: ScreenRow[];
  rev: number;
}

export function createScreenGrid(cols: number, rows: number): ScreenGridState {
  const safeCols = Math.max(0, Math.min(MAX_SCREEN_COLS, Math.trunc(cols)));
  const safeRows = Math.max(0, Math.min(MAX_SCREEN_ROWS, Math.trunc(rows)));
  return {
    cols: safeCols,
    rows: safeRows,
    scrollbackLength: 0,
    scrollbackVersion: 0,
    cursorX: 0,
    cursorY: 0,
    cursorVisible: true,
    cursorStyle: "block",
    cursorBlink: true,
    modes: MODE_AUTO_WRAP,
    title: "",
    styles: new StyleTable(),
    lines: Array.from({ length: safeRows }, () => createEmptyRow(safeCols)),
    rev: 0,
  };
}

export function resizeScreenGrid(grid: ScreenGridState, cols: number, rows: number): void {
  const safeCols = Math.max(0, Math.min(MAX_SCREEN_COLS, Math.trunc(cols)));
  const safeRows = Math.max(0, Math.min(MAX_SCREEN_ROWS, Math.trunc(rows)));
  if (grid.cols === safeCols && grid.rows === safeRows) return;
  grid.cols = safeCols;
  grid.rows = safeRows;
  grid.lines = Array.from({ length: safeRows }, () => createEmptyRow(safeCols));
}

/** FNV-1a 32-bit hash of a single row's visual state (text + widths + resolved fg/bg/flags). */
export function hashRow(row: ScreenRow, styles: StyleTable): number {
  let h = 0x811c9dc5;
  h = Math.imul(h ^ (row.isWrapped ? 1 : 0), 0x01000193);
  const chars = row.chars;
  const widths = row.widths;
  const rowStyles = row.styles;
  const styleEntries = styles.entries;
  const cols = chars.length;
  for (let x = 0; x < cols; x++) {
    const ch = chars[x]!;
    const w = widths[x]!;
    const st = styleEntries[rowStyles[x]!] ?? DEFAULT_STYLE;
    h = Math.imul(h ^ w, 0x01000193);
    h = Math.imul(h ^ st.fg, 0x01000193);
    h = Math.imul(h ^ st.bg, 0x01000193);
    h = Math.imul(h ^ st.flags, 0x01000193);
    const len = ch.length;
    h = Math.imul(h ^ len, 0x01000193);
    if (len === 1) {
      h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
    } else if (len > 1) {
      for (let k = 0; k < len; k++) {
        h = Math.imul(h ^ ch.charCodeAt(k), 0x01000193);
      }
    }
  }
  return h >>> 0;
}

/** FNV-1a 32-bit checksum over the entire screen state for desync detection. */
export function computeScreenChecksum(grid: ScreenGridState): number {
  let h = 0x811c9dc5;
  h = Math.imul(h ^ grid.cols, 0x01000193);
  h = Math.imul(h ^ grid.rows, 0x01000193);
  h = Math.imul(h ^ grid.scrollbackVersion, 0x01000193);
  h = Math.imul(h ^ grid.cursorX, 0x01000193);
  h = Math.imul(h ^ grid.cursorY, 0x01000193);
  h = Math.imul(h ^ (grid.cursorVisible ? 1 : 0), 0x01000193);
  h = Math.imul(h ^ CURSOR_STYLE_TO_BYTE[grid.cursorStyle], 0x01000193);
  h = Math.imul(h ^ (grid.cursorBlink ? 1 : 0), 0x01000193);
  h = Math.imul(h ^ grid.modes, 0x01000193);
  for (let i = 0; i < grid.title.length; i++) {
    h = Math.imul(h ^ grid.title.charCodeAt(i), 0x01000193);
  }
  for (let y = 0; y < grid.rows; y++) {
    const rh = hashRow(grid.lines[y]!, grid.styles);
    h = Math.imul(h ^ rh, 0x01000193);
  }
  return h >>> 0;
}

// --- Binary frame encoder/decoder ---

export interface ScrollShiftHint {
  top: number;
  bottom: number;
  /** Positive = lines scrolled up (content moves toward row 0); negative = scrolled down. */
  delta: number;
}

export interface ScreenFrameInput {
  terminalId: string;
  rev: number;
  /** 0 for full snapshot (replaces grid & resets style table), > 0 for incremental delta. */
  baseRev: number;
  grid: ScreenGridState;
  /** Starting index in `grid.styles.entries` of styles new to this subscriber. */
  styleStartIndex: number;
  /** Optional scroll shifts to apply to the subscriber's previous grid before patching rows. */
  scrollShifts?: readonly ScrollShiftHint[];
  /** Indices of rows to transmit. For full snapshots, typically all non-empty rows. */
  dirtyRows: readonly number[];
  /** Whether to include the full checksum (always true on snapshots & periodic delta frames). */
  includeChecksum?: boolean;
}

export interface DecodedScreenFrame {
  terminalId: string;
  rev: number;
  baseRev: number;
  isSnapshot: boolean;
  hasChecksum: boolean;
  checksum: number;
  cols: number;
  rows: number;
  scrollbackLength: number;
  scrollbackVersion: number;
  cursorX: number;
  cursorY: number;
  cursorVisible: boolean;
  cursorStyle: CursorStyle;
  cursorBlink: boolean;
  modes: number;
  title: string;
  styleStartIndex: number;
  newStyles: StyleEntry[];
  scrollShifts: ScrollShiftHint[];
  dirtyRows: { rowIndex: number; row: ScreenRow }[];
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const FRAME_FLAG_SNAPSHOT = 1 << 0;
const FRAME_FLAG_HAS_CHECKSUM = 1 << 1;

const RUN_KIND_ASCII = 0;
const RUN_KIND_RLE = 1;
const RUN_KIND_UNICODE = 2;

/** Growable byte buffer with zero-copy subarray extraction. */
class ByteWriter {
  private buf: Uint8Array;
  private view: DataView;
  pos = 0;

  constructor(initialCapacity = 4096) {
    this.buf = new Uint8Array(initialCapacity);
    this.view = new DataView(this.buf.buffer);
  }

  private ensure(extra: number): void {
    if (this.pos + extra <= this.buf.byteLength) return;
    let next = this.buf.byteLength * 2;
    while (next < this.pos + extra) next *= 2;
    const grown = new Uint8Array(next);
    grown.set(this.buf.subarray(0, this.pos));
    this.buf = grown;
    this.view = new DataView(this.buf.buffer);
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  i16(v: number): void {
    this.ensure(2);
    this.view.setInt16(this.pos, v);
    this.pos += 2;
  }

  u16(v: number): void {
    this.ensure(2);
    this.view.setUint16(this.pos, v);
    this.pos += 2;
  }

  u32(v: number): void {
    this.ensure(4);
    this.view.setUint32(this.pos, v >>> 0);
    this.pos += 4;
  }

  bytes(src: Uint8Array): void {
    this.ensure(src.byteLength);
    this.buf.set(src, this.pos);
    this.pos += src.byteLength;
  }

  finish(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

function isSimpleAsciiCell(ch: string, width: number): boolean {
  if (width !== 1) return false;
  if (ch.length === 0) return true; // blank cell -> space
  if (ch.length !== 1) return false;
  const code = ch.charCodeAt(0);
  return code >= 0x20 && code <= 0x7e;
}

/** Find effective length of a row excluding trailing default-styled empty cells. */
function trimmedRowLength(row: ScreenRow): number {
  let end = row.chars.length;
  while (end > 0) {
    const i = end - 1;
    if (row.styles[i] !== 0 || row.widths[i] !== 1 || row.chars[i] !== "") break;
    end--;
  }
  return end;
}

/** Encode one row's runs into `w`. */
export function encodeRowRuns(w: ByteWriter, row: ScreenRow): void {
  const end = trimmedRowLength(row);
  // Reserve space for header: isWrapped(u8), runCount(u16)
  w.u8(row.isWrapped ? 1 : 0);
  const runCountPos = w.pos;
  w.u16(0);
  let runCount = 0;

  let x = 0;
  while (x < end) {
    const styleId = row.styles[x]!;
    const ch0 = row.chars[x]!;
    const w0 = row.widths[x]!;

    // 1. Check for RLE repeat of identical cell (width === 1, same styleId, count >= 4)
    if (w0 === 1) {
      let rep = 1;
      while (
        x + rep < end &&
        row.styles[x + rep] === styleId &&
        row.widths[x + rep] === 1 &&
        row.chars[x + rep] === ch0
      ) {
        rep++;
      }
      if (rep >= 4) {
        w.u8(RUN_KIND_RLE);
        w.u16(styleId);
        w.u16(rep);
        const charBytes = ch0.length === 0 ? new Uint8Array(0) : textEncoder.encode(ch0);
        w.u8(charBytes.byteLength);
        if (charBytes.byteLength > 0) w.bytes(charBytes);
        x += rep;
        runCount++;
        continue;
      }
    }

    // 2. Check for simple printable ASCII run (note: empty "" cell is distinguished from " " only
    //    when exactness matters; to preserve exact "" vs " " cell fidelity for C1 differential tests,
    //    encode empty "" as 0x00 in RUN_KIND_ASCII!).
    if (isSimpleAsciiCell(ch0, w0)) {
      const start = x;
      let count = 0;
      while (
        x < end &&
        row.styles[x] === styleId &&
        isSimpleAsciiCell(row.chars[x]!, row.widths[x]!)
      ) {
        // Stop before an RLE run of >= 4 identical chars so RLE wins
        if (
          count > 0 &&
          x + 3 < end &&
          row.styles[x + 1] === styleId &&
          row.styles[x + 2] === styleId &&
          row.styles[x + 3] === styleId &&
          row.widths[x + 1] === 1 &&
          row.widths[x + 2] === 1 &&
          row.widths[x + 3] === 1 &&
          row.chars[x] === row.chars[x + 1] &&
          row.chars[x] === row.chars[x + 2] &&
          row.chars[x] === row.chars[x + 3]
        ) {
          break;
        }
        x++;
        count++;
      }
      w.u8(RUN_KIND_ASCII);
      w.u16(styleId);
      w.u16(count);
      for (let i = start; i < start + count; i++) {
        const c = row.chars[i]!;
        w.u8(c.length === 0 ? 0 : c.charCodeAt(0));
      }
      runCount++;
      continue;
    }

    // 3. Unicode / wide / combining cell run (same styleId)
    const start = x;
    let count = 0;
    while (
      x < end &&
      row.styles[x] === styleId &&
      !isSimpleAsciiCell(row.chars[x]!, row.widths[x]!)
    ) {
      x++;
      count++;
    }
    w.u8(RUN_KIND_UNICODE);
    w.u16(styleId);
    w.u16(count);
    for (let i = start; i < start + count; i++) {
      w.u8(row.widths[i]!);
      const c = row.chars[i]!;
      if (c.length === 0) {
        w.u8(0);
      } else {
        const encoded = textEncoder.encode(c);
        w.u8(Math.min(255, encoded.byteLength));
        w.bytes(encoded.subarray(0, 255));
      }
    }
    runCount++;
  }

  // Patch runCount back at runCountPos
  const savedPos = w.pos;
  w.pos = runCountPos;
  w.u16(runCount);
  w.pos = savedPos;
}

/** Decode one row's runs from `bytes` starting at `offset` into `row`, returning new offset. */
export function decodeRowRuns(
  bytes: Uint8Array,
  view: DataView,
  offset: number,
  row: ScreenRow,
): number {
  clearRow(row);
  let pos = offset;
  row.isWrapped = bytes[pos++]! !== 0;
  const runCount = view.getUint16(pos);
  pos += 2;
  const cols = row.chars.length;
  let col = 0;

  for (let r = 0; r < runCount; r++) {
    const kind = bytes[pos++]!;
    const styleId = view.getUint16(pos);
    pos += 2;
    const count = view.getUint16(pos);
    pos += 2;

    if (kind === RUN_KIND_RLE) {
      const charLen = bytes[pos++]!;
      const ch = charLen === 0 ? "" : textDecoder.decode(bytes.subarray(pos, pos + charLen));
      pos += charLen;
      const limit = Math.min(cols, col + count);
      for (; col < limit; col++) {
        row.chars[col] = ch;
        row.widths[col] = 1;
        row.styles[col] = styleId;
      }
    } else if (kind === RUN_KIND_ASCII) {
      for (let i = 0; i < count; i++) {
        const code = bytes[pos++]!;
        if (col < cols) {
          row.chars[col] = code === 0 ? "" : String.fromCharCode(code);
          row.widths[col] = 1;
          row.styles[col] = styleId;
          col++;
        }
      }
    } else if (kind === RUN_KIND_UNICODE) {
      for (let i = 0; i < count; i++) {
        const width = bytes[pos++]!;
        const byteLen = bytes[pos++]!;
        const ch = byteLen === 0 ? "" : textDecoder.decode(bytes.subarray(pos, pos + byteLen));
        pos += byteLen;
        if (col < cols) {
          row.chars[col] = ch;
          row.widths[col] = width;
          row.styles[col] = styleId;
          col++;
        }
      }
    } else {
      throw new Error(`Unknown screen row run kind: ${kind}`);
    }
  }
  return pos;
}

export function encodeScreenFrame(input: ScreenFrameInput): Uint8Array {
  const { grid } = input;
  const isSnapshot = input.baseRev === 0;
  const includeChecksum = input.includeChecksum ?? isSnapshot;
  const w = new ByteWriter(isSnapshot ? Math.max(4096, grid.cols * grid.rows) : 1024);

  // Header: type (0x03) + 36-byte UUID
  w.u8(BIN_MSG_SCREEN_FRAME);
  const idBytes = textEncoder.encode(input.terminalId);
  if (idBytes.byteLength !== 36) {
    throw new Error(`Expected 36-byte terminalId, got ${idBytes.byteLength}`);
  }
  w.bytes(idBytes);

  w.u32(input.rev);
  w.u32(input.baseRev);
  const flags =
    (isSnapshot ? FRAME_FLAG_SNAPSHOT : 0) | (includeChecksum ? FRAME_FLAG_HAS_CHECKSUM : 0);
  w.u8(flags);
  w.u16(grid.cols);
  w.u16(grid.rows);
  w.u32(grid.scrollbackLength);
  w.u32(grid.scrollbackVersion);
  w.u16(grid.cursorX);
  w.u16(grid.cursorY);
  const cursorMeta =
    (grid.cursorVisible ? 1 : 0) |
    (grid.cursorBlink ? 2 : 0) |
    ((CURSOR_STYLE_TO_BYTE[grid.cursorStyle] & 0x3) << 2);
  w.u8(cursorMeta);
  w.u32(grid.modes);
  w.u32(includeChecksum ? computeScreenChecksum(grid) : 0);

  const titleBytes = textEncoder.encode(grid.title);
  w.u16(Math.min(65535, titleBytes.byteLength));
  if (titleBytes.byteLength > 0) w.bytes(titleBytes.subarray(0, 65535));

  // New interned styles
  const styleStart = isSnapshot ? 1 : Math.max(1, input.styleStartIndex);
  const styleEnd = grid.styles.entries.length;
  const newStyleCount = Math.max(0, styleEnd - styleStart);
  w.u16(styleStart);
  w.u16(newStyleCount);
  for (let i = styleStart; i < styleEnd; i++) {
    const s = grid.styles.entries[i]!;
    w.u32(s.fg);
    w.u32(s.bg);
    w.u32(s.flags);
  }

  // Scroll shifts
  const shifts = isSnapshot ? [] : (input.scrollShifts ?? []);
  w.u8(Math.min(255, shifts.length));
  for (let i = 0; i < Math.min(255, shifts.length); i++) {
    const s = shifts[i]!;
    w.u16(s.top);
    w.u16(s.bottom);
    w.i16(s.delta);
  }

  // Dirty rows
  w.u16(input.dirtyRows.length);
  for (const rowIndex of input.dirtyRows) {
    w.u16(rowIndex);
    encodeRowRuns(w, grid.lines[rowIndex]!);
  }

  return w.finish();
}

export function decodeScreenFrame(bytes: Uint8Array): DecodedScreenFrame {
  if (bytes.byteLength < SCREEN_FRAME_HEADER_SIZE + 35) {
    throw new Error("Screen frame truncated");
  }
  if (bytes[0] !== BIN_MSG_SCREEN_FRAME) {
    throw new Error(`Expected screen frame type 0x03, got 0x${bytes[0]?.toString(16)}`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const terminalId = String.fromCharCode(...bytes.subarray(1, SCREEN_FRAME_HEADER_SIZE));
  let pos = SCREEN_FRAME_HEADER_SIZE;

  const rev = view.getUint32(pos);
  pos += 4;
  const baseRev = view.getUint32(pos);
  pos += 4;
  const flags = bytes[pos++]!;
  const isSnapshot = (flags & FRAME_FLAG_SNAPSHOT) !== 0;
  const hasChecksum = (flags & FRAME_FLAG_HAS_CHECKSUM) !== 0;
  const cols = view.getUint16(pos);
  pos += 2;
  const rows = view.getUint16(pos);
  pos += 2;
  if (cols > MAX_SCREEN_COLS || rows > MAX_SCREEN_ROWS) {
    throw new Error(`Screen dimensions out of bounds: ${cols}x${rows}`);
  }
  const scrollbackLength = view.getUint32(pos);
  pos += 4;
  const scrollbackVersion = view.getUint32(pos);
  pos += 4;
  const cursorX = view.getUint16(pos);
  pos += 2;
  const cursorY = view.getUint16(pos);
  pos += 2;
  const cursorMeta = bytes[pos++]!;
  const cursorVisible = (cursorMeta & 1) !== 0;
  const cursorBlink = (cursorMeta & 2) !== 0;
  const cursorStyle = BYTE_TO_CURSOR_STYLE[(cursorMeta >> 2) & 0x3] ?? "block";
  const modes = view.getUint32(pos);
  pos += 4;
  const checksum = view.getUint32(pos);
  pos += 4;

  const titleLen = view.getUint16(pos);
  pos += 2;
  const title = titleLen > 0 ? textDecoder.decode(bytes.subarray(pos, pos + titleLen)) : "";
  pos += titleLen;

  const styleStartIndex = view.getUint16(pos);
  pos += 2;
  const newStyleCount = view.getUint16(pos);
  pos += 2;
  if (newStyleCount > MAX_STYLES_PER_FRAME) {
    throw new Error(`Too many style entries in screen frame: ${newStyleCount}`);
  }
  const newStyles: StyleEntry[] = [];
  for (let i = 0; i < newStyleCount; i++) {
    const fg = view.getUint32(pos);
    pos += 4;
    const bg = view.getUint32(pos);
    pos += 4;
    const stFlags = view.getUint32(pos);
    pos += 4;
    newStyles.push({ fg, bg, flags: stFlags });
  }

  const shiftCount = bytes[pos++]!;
  const scrollShifts: ScrollShiftHint[] = [];
  for (let i = 0; i < shiftCount; i++) {
    const top = view.getUint16(pos);
    pos += 2;
    const bottom = view.getUint16(pos);
    pos += 2;
    const delta = view.getInt16(pos);
    pos += 2;
    scrollShifts.push({ top, bottom, delta });
  }

  const dirtyCount = view.getUint16(pos);
  pos += 2;
  if (dirtyCount > MAX_SCREEN_ROWS) {
    throw new Error(`Too many dirty rows in screen frame: ${dirtyCount}`);
  }
  const dirtyRows: { rowIndex: number; row: ScreenRow }[] = [];
  for (let i = 0; i < dirtyCount; i++) {
    const rowIndex = view.getUint16(pos);
    pos += 2;
    const row = createEmptyRow(cols);
    pos = decodeRowRuns(bytes, view, pos, row);
    dirtyRows.push({ rowIndex, row });
  }

  return {
    terminalId,
    rev,
    baseRev,
    isSnapshot,
    hasChecksum,
    checksum,
    cols,
    rows,
    scrollbackLength,
    scrollbackVersion,
    cursorX,
    cursorY,
    cursorVisible,
    cursorStyle,
    cursorBlink,
    modes,
    title,
    styleStartIndex,
    newStyles,
    scrollShifts,
    dirtyRows,
  };
}

/**
 * Apply a decoded screen frame to a client's `ScreenGridState`.
 * Returns `{ applied, checksumMismatch }`. If `baseRev` doesn't match `grid.rev` (and not a
 * snapshot), returns `applied: false` so the client requests a full resync.
 */
export function applyScreenFrame(
  grid: ScreenGridState,
  frame: DecodedScreenFrame,
): { applied: boolean; checksumMismatch: boolean } {
  if (!frame.isSnapshot && frame.baseRev !== grid.rev) {
    return { applied: false, checksumMismatch: false };
  }

  if (frame.isSnapshot) {
    resizeScreenGrid(grid, frame.cols, frame.rows);
    grid.styles.reset();
    for (let y = 0; y < grid.rows; y++) clearRow(grid.lines[y]!);
  } else if (grid.cols !== frame.cols || grid.rows !== frame.rows) {
    return { applied: false, checksumMismatch: false };
  }

  // Append newly interned styles in order
  if (frame.newStyles.length > 0) {
    if (frame.styleStartIndex !== grid.styles.entries.length) {
      // Style table out of sync -> request snapshot
      if (!frame.isSnapshot) return { applied: false, checksumMismatch: false };
    }
    for (const s of frame.newStyles) {
      grid.styles.entries.push(s);
    }
  }

  // Apply scroll shifts before patching dirty rows
  for (const shift of frame.scrollShifts) {
    const { top, bottom, delta } = shift;
    if (top < 0 || bottom >= grid.rows || top > bottom || delta === 0) continue;
    if (delta > 0) {
      // Scroll up: row y gets row y + delta
      for (let y = top; y <= bottom - delta; y++) {
        copyRow(grid.lines[y]!, grid.lines[y + delta]!);
      }
      for (let y = Math.max(top, bottom - delta + 1); y <= bottom; y++) {
        clearRow(grid.lines[y]!);
      }
    } else {
      const abs = -delta;
      // Scroll down: row y gets row y - abs
      for (let y = bottom; y >= top + abs; y--) {
        copyRow(grid.lines[y]!, grid.lines[y - abs]!);
      }
      for (let y = top; y <= Math.min(bottom, top + abs - 1); y++) {
        clearRow(grid.lines[y]!);
      }
    }
  }

  for (const { rowIndex, row } of frame.dirtyRows) {
    if (rowIndex >= 0 && rowIndex < grid.rows) {
      grid.lines[rowIndex] = row;
    }
  }

  grid.scrollbackLength = frame.scrollbackLength;
  grid.scrollbackVersion = frame.scrollbackVersion;
  grid.cursorX = frame.cursorX;
  grid.cursorY = frame.cursorY;
  grid.cursorVisible = frame.cursorVisible;
  grid.cursorStyle = frame.cursorStyle;
  grid.cursorBlink = frame.cursorBlink;
  grid.modes = frame.modes;
  grid.title = frame.title;
  grid.rev = frame.rev;

  if (frame.hasChecksum) {
    const localChecksum = computeScreenChecksum(grid);
    if (localChecksum !== frame.checksum) {
      return { applied: true, checksumMismatch: true };
    }
  }
  return { applied: true, checksumMismatch: false };
}

// --- Scrollback paging & full-history search payloads ---

export interface SerializedScrollbackPage {
  id: string;
  /** 0-indexed line from top of scrollback buffer. */
  startLine: number;
  totalScrollbackLines: number;
  cols: number;
  /** Base64-encoded binary block: [styleCount: u16][styles...][rowCount: u16][rows...] */
  rowsBase64: string;
}

export function encodeScrollbackRows(rows: readonly ScreenRow[], styles: StyleTable): Uint8Array {
  const w = new ByteWriter(Math.max(1024, rows.length * 64));
  const styleCount = Math.max(0, styles.entries.length - 1);
  w.u16(styleCount);
  for (let i = 1; i <= styleCount; i++) {
    const s = styles.entries[i]!;
    w.u32(s.fg);
    w.u32(s.bg);
    w.u32(s.flags);
  }
  w.u16(rows.length);
  for (const row of rows) {
    encodeRowRuns(w, row);
  }
  return w.finish();
}

export function decodeScrollbackRows(
  bytes: Uint8Array,
  cols: number,
): { styles: StyleTable; rows: ScreenRow[] } {
  const safeCols = Math.max(0, Math.min(MAX_SCREEN_COLS, Math.trunc(cols)));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  const styles = new StyleTable();
  const styleCount = view.getUint16(pos);
  pos += 2;
  if (styleCount > MAX_STYLES_PER_FRAME) {
    throw new Error(`Too many style entries in scrollback page: ${styleCount}`);
  }
  for (let i = 0; i < styleCount; i++) {
    const fg = view.getUint32(pos);
    pos += 4;
    const bg = view.getUint32(pos);
    pos += 4;
    const flags = view.getUint32(pos);
    pos += 4;
    styles.entries.push({ fg, bg, flags });
  }
  const rowCount = view.getUint16(pos);
  pos += 2;
  if (rowCount > MAX_SCROLLBACK_ROWS_PER_PAGE) {
    throw new Error(`Too many rows in scrollback page: ${rowCount}`);
  }
  const rows: ScreenRow[] = [];
  for (let i = 0; i < rowCount; i++) {
    const row = createEmptyRow(safeCols);
    pos = decodeRowRuns(bytes, view, pos, row);
    rows.push(row);
  }
  return { styles, rows };
}

export interface TerminalSearchMatch {
  /** Absolute line index in buffer (0 .. scrollbackLength + rows - 1). */
  line: number;
  /** Starting column (0-indexed). */
  col: number;
  /** Length in columns. */
  length: number;
}

export interface TerminalSearchResult {
  id: string;
  query: string;
  matches: TerminalSearchMatch[];
  truncated: boolean;
}
