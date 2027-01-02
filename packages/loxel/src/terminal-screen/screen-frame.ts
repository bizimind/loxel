/**
 * The binary messages that carry screens from the terminal host to a renderer, and its answers.
 * A frame turns the screen of one version into that of a later one, or starts over from nothing. It
 * depends only on the two, so renderers that hold the same version share it.
 *
 * Every message starts with its type and the number of the subscription it belongs to, at fixed
 * places, so the server passes messages on without reading more. Bytes 0x01 and 0x02 are the
 * terminal's raw output and input (api/terminal-stream.ts).
 */
import {
  MAX_HISTORY_PAGE_LINES,
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ROWS,
} from "@/api/terminal-limits";

import { ByteReader, ByteWriter } from "./byte-stream";
import { RowDecoder, RowEncoder } from "./row-codec";
import { packModes, type ScreenState, screenChecksum, unpackModes } from "./screen-model";
import { blankRow, isSameRow, rowChecksum, type ScreenRow } from "./screen-row";

export const SCREEN_MSG = {
  /** Host to renderer: [type][subscription: u32][version][version - base, 0 for none][parts]... */
  frame: 0x03,
  /** Renderer to host: [type][subscription: u32][version]: the renderer holds this version. */
  ack: 0x04,
  /** Host to renderer: [type][subscription: u32][request][generation][historyStart][first][rows]... */
  history: 0x05,
} as const;
const SUBSCRIPTION_OFFSET = 1;
export const SCREEN_HEADER_SIZE = 5;

/** Which parts a frame has. */
const PART = {
  cursor: 0x01,
  modes: 0x02,
  lines: 0x04,
  title: 0x08,
  size: 0x10,
  colors: 0x20,
  moves: 0x40,
  checksum: 0x80,
  rows: 0x100,
} as const;

/** The subscription a message belongs to, and a message for another one with the same content. */
export function subscriptionOf(message: Uint8Array): number {
  return new DataView(message.buffer, message.byteOffset).getUint32(SUBSCRIPTION_OFFSET);
}
export function addressTo(message: Uint8Array, subscription: number): void {
  new DataView(message.buffer, message.byteOffset).setUint32(SUBSCRIPTION_OFFSET, subscription);
}

/** Rows of the new screen found in the old one: `count` of them from `from`, now at `to`. */
interface Move {
  to: number;
  from: number;
  count: number;
}

/**
 * Where the rows of `next` were in `base`: a scroll, a scrolled region or a repaint moves rows
 * without changing them. `sources[y]` is the row `next.rows[y]` equals or resembles most.
 */
function findMoves(base: ScreenState, next: ScreenState, sources: (number | null)[]): Move[] {
  const moves: Move[] = [];
  const height = next.rows.length;
  /** Rows of the old screen by identity: a row that did not change is the same object. */
  let places: Map<ScreenRow, number> | null = null;
  for (let y = 0; y < height; y++) {
    const row = next.rows[y]!;
    if (row === base.rows[y]) {
      sources[y] = y;
      continue;
    }
    places ??= new Map(base.rows.map((old, place) => [old, place]));
    const from = places.get(row);
    sources[y] = from ?? null;
    if (from === undefined || from === y) continue;
    const previous = moves.at(-1);
    if (previous && previous.to + previous.count === y && previous.from + previous.count === from) {
      previous.count++;
    } else moves.push({ to: y, from, count: 1 });
  }
  return moves;
}

const writer = new ByteWriter();
const encoder = new RowEncoder(writer);
const isSameColors = (a: ReadonlyMap<number, number>, b: ReadonlyMap<number, number>) =>
  a === b || (a.size === b.size && [...a].every(([index, color]) => b.get(index) === color));

/**
 * The frame from `base` to `next`, or a whole screen without one, for no subscription yet
 * ({@link addressTo}). Rows are compared by identity first, so a capture must keep the objects of
 * the rows that stayed the same.
 */
export function encodeFrame(
  base: ScreenState | null,
  next: ScreenState,
  { withChecksum = false, checksumOf = rowChecksum } = {},
): Uint8Array<ArrayBuffer> {
  // A resized screen has nothing to build on: every row may have been laid out again.
  const from =
    base && base.cols === next.cols && base.rows.length === next.rows.length ? base : null;
  const out = writer;
  out.reset();
  encoder.reset();
  out.byte(SCREEN_MSG.frame);
  out.uint32(0);
  out.varint(next.version);
  out.varint(from ? next.version - from.version : 0);

  const sources: (number | null)[] = [];
  const moves = from ? findMoves(from, next, sources) : [];
  const changed: number[] = [];
  for (let y = 0; y < next.rows.length; y++) if (!from || sources[y] === null) changed.push(y);
  const modes = packModes(next.modes);
  const hasLines =
    !from ||
    from.top !== next.top ||
    from.historyStart !== next.historyStart ||
    from.generation !== next.generation;
  const parts =
    (!from || from.cursorX !== next.cursorX || from.cursorY !== next.cursorY ? PART.cursor : 0) |
    (!from || packModes(from.modes) !== modes ? PART.modes : 0) |
    (hasLines ? PART.lines : 0) |
    (!from || from.title !== next.title ? PART.title : 0) |
    (from ? 0 : PART.size) |
    (!from || !isSameColors(from.colors, next.colors) ? PART.colors : 0) |
    (moves.length > 0 ? PART.moves : 0) |
    (withChecksum ? PART.checksum : 0) |
    (changed.length > 0 ? PART.rows : 0);
  out.varint(parts);
  if (parts & PART.size) {
    out.varint(next.cols);
    out.varint(next.rows.length);
  }
  if (parts & PART.cursor) {
    out.varint(next.cursorX);
    out.varint(next.cursorY);
  }
  if (parts & PART.modes) out.varint(modes);
  if (parts & PART.lines) {
    out.varint(next.generation);
    out.varint(next.historyStart);
    out.varint(next.top - next.historyStart);
  }
  if (parts & PART.title) out.text(next.title);
  if (parts & PART.colors) {
    out.varint(next.colors.size);
    for (const [index, color] of next.colors) {
      out.varint(index);
      out.varint(color);
    }
  }
  if (parts & PART.moves) {
    out.varint(moves.length);
    for (const move of moves) {
      out.varint(move.to);
      out.varint(move.from);
      out.varint(move.count);
    }
  }
  if (parts & PART.checksum) out.uint32(screenChecksum(next, checksumOf));
  if (parts & PART.rows) {
    out.varint(changed.length);
    let expected = 0;
    for (const y of changed) {
      const row = next.rows[y]!;
      out.varint((y - expected) * 2 + (row.isWrapped ? 1 : 0));
      expected = y + 1;
      encoder.encode(row, from?.rows[y] ?? null);
    }
  }
  return out.take();
}

/** A frame that does not fit the screen the renderer has: it needs a whole one. */
export class ScreenMismatchError extends Error {
  override name = "ScreenMismatchError";
}

export interface DecodedFrame {
  state: ScreenState;
  /** The rows to draw again, of the new screen. */
  changed: number[];
  /** Whether the frame was a whole screen rather than changes to the last one. */
  isWhole: boolean;
}

/**
 * Apply the frame `message` to the one of `screens` it starts from. Throws a
 * {@link ScreenMismatchError} when it is none of them.
 */
export function decodeFrame(
  message: Uint8Array,
  ...screens: readonly (ScreenState | null)[]
): DecodedFrame {
  const input = new ByteReader(message, SCREEN_HEADER_SIZE);
  const version = input.varint();
  const since = input.varint();
  const base = screens.find((screen) => screen?.version === version - since);
  if (since > 0 && !base) {
    const held = screens.map((screen) => screen?.version ?? "none").join(", ");
    throw new ScreenMismatchError(`A frame from version ${version - since} came for ${held}`);
  }
  const from = since > 0 && base ? base : null;
  const parts = input.varint();
  const cols = parts & PART.size ? input.varint() : from!.cols;
  const height = parts & PART.size ? input.varint() : from!.rows.length;
  if (cols > MAX_TERMINAL_COLS || height > MAX_TERMINAL_ROWS) {
    throw new ScreenMismatchError(`A screen of ${cols} by ${height} came`);
  }
  const next: ScreenState = {
    version,
    cols,
    rows: [],
    cursorX: from?.cursorX ?? 0,
    cursorY: from?.cursorY ?? 0,
    modes: from?.modes ?? unpackModes(0),
    title: from?.title ?? "",
    historyStart: from?.historyStart ?? 0,
    top: from?.top ?? 0,
    generation: from?.generation ?? 0,
    colors: from?.colors ?? new Map(),
  };
  if (parts & PART.cursor) {
    next.cursorX = input.varint();
    next.cursorY = input.varint();
  }
  if (parts & PART.modes) next.modes = unpackModes(input.varint());
  if (parts & PART.lines) {
    next.generation = input.varint();
    next.historyStart = input.varint();
    next.top = next.historyStart + input.varint();
  }
  if (parts & PART.title) next.title = input.text();
  if (parts & PART.colors) {
    const colors = new Map<number, number>();
    for (let left = input.varint(); left > 0; left--) colors.set(input.varint(), input.varint());
    next.colors = colors;
  }
  const rows = from ? [...from.rows] : Array.from({ length: height }, () => blankRow(cols));
  if (parts & PART.moves) {
    for (let left = input.varint(); left > 0; left--) {
      const [to, source, count] = [input.varint(), input.varint(), input.varint()];
      if (to + count > height || source + count > (from?.rows.length ?? 0)) {
        throw new ScreenMismatchError("Rows moved from or to outside of the screen");
      }
      for (let i = 0; i < count; i++) rows[to + i] = from!.rows[source + i]!;
    }
  }
  const checksum = parts & PART.checksum ? input.uint32() : null;
  if (parts & PART.rows) {
    const decoder = new RowDecoder(input);
    let y = 0;
    for (let left = input.varint(); left > 0; left--) {
      const header = input.varint();
      y += Math.floor(header / 2);
      if (y >= height) throw new Error("A row is below its screen");
      rows[y] = decoder.decode(cols, from?.rows[y] ?? null, header % 2 === 1);
      y++;
    }
  }
  next.rows = rows;
  if (checksum !== null && checksum !== screenChecksum(next)) {
    throw new ScreenMismatchError(`The screen of version ${version} differs from its host's`);
  }
  const changed: number[] = [];
  for (let row = 0; row < height; row++) if (rows[row] !== from?.rows[row]) changed.push(row);
  return { state: next, changed, isWhole: from === null };
}

export function encodeAck(subscription: number, version: number): Uint8Array<ArrayBuffer> {
  const out = new ByteWriter();
  out.byte(SCREEN_MSG.ack);
  out.uint32(subscription);
  out.varint(version);
  return out.take();
}

export const decodeAck = (message: Uint8Array): number =>
  new ByteReader(message, SCREEN_HEADER_SIZE).varint();

/** Lines of a terminal's history, asked for by number. */
export interface HistoryPage {
  request: number;
  generation: number;
  historyStart: number;
  /** The number of the first of `rows`. */
  first: number;
  rows: ScreenRow[];
}

export function encodeHistoryPage(page: HistoryPage, cols: number): Uint8Array<ArrayBuffer> {
  const out = writer;
  out.reset();
  encoder.reset();
  out.byte(SCREEN_MSG.history);
  out.uint32(0);
  for (const value of [page.request, page.generation, page.historyStart, page.first, cols]) {
    out.varint(value);
  }
  out.varint(page.rows.length);
  for (const row of page.rows) {
    out.byte(row.isWrapped ? 1 : 0);
    encoder.encode(row, null);
  }
  return out.take();
}

export function decodeHistoryPage(message: Uint8Array): HistoryPage {
  const input = new ByteReader(message, SCREEN_HEADER_SIZE);
  const [request, generation, historyStart, first, cols, count] = [
    input.varint(),
    input.varint(),
    input.varint(),
    input.varint(),
    input.varint(),
    input.varint(),
  ];
  if (cols > MAX_TERMINAL_COLS || count > MAX_HISTORY_PAGE_LINES) {
    throw new Error(`A page of ${count} lines of ${cols} columns came`);
  }
  const decoder = new RowDecoder(input);
  const rows = Array.from({ length: count }, () => {
    const isWrapped = input.byte() === 1;
    return decoder.decode(cols, null, isWrapped);
  });
  return { request, generation, historyStart, first, rows };
}

/** Whether two screens are the same in all a renderer is told. */
export function isSameScreen(a: ScreenState, b: ScreenState): boolean {
  return (
    a.cols === b.cols &&
    a.rows.length === b.rows.length &&
    a.cursorX === b.cursorX &&
    a.cursorY === b.cursorY &&
    a.title === b.title &&
    a.historyStart === b.historyStart &&
    a.top === b.top &&
    a.generation === b.generation &&
    packModes(a.modes) === packModes(b.modes) &&
    isSameColors(a.colors, b.colors) &&
    a.rows.every((row, y) => isSameRow(row, b.rows[y]!))
  );
}
