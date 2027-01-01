/**
 * Runs in a window of its own: records every frame the app's window presents, as a screen share
 * does, and reads the terminals in them back to cells, from the pixels alone. The terminals print
 * {@link patternLine}s and have the colors of `frames.ts`.
 */

/** Not in TypeScript's DOM library yet. */
declare class MediaStreamTrackProcessor {
  constructor(init: { track: MediaStreamTrack; maxBufferSize: number });
  readonly readable: ReadableStream<VideoFrame>;
}

/** Brightness in the frames, which have 16 for black and 235 for white. */
export const LUMA = { nothing: 16, picture: 57, text: 235 };
const TOLERANCE = 2;
const BRIGHT = (LUMA.picture + LUMA.text) / 2;
/** Smaller than the padding around a terminal, so that looking this often cannot miss it. */
const STEP = 6;
const REACH = 5;
/** How far outside the first place found a padding can start. */
const MARGIN = STEP + REACH;

export interface SeenCell {
  width: number;
  height: number;
  /** Kept free at the right of a terminal. */
  scrollbar: number;
}

export interface ReaderOptions {
  width: number;
  height: number;
  /** The brightness of each terminal's padding, and how wide that is in pixels. */
  paddings: readonly number[];
  padding: number;
  /** The sizes a cell may have: one, or more where the change is to the font or the display. */
  cells: readonly SeenCell[];
  keepsPictures: boolean;
  /**
   * The sizes of the app's window in pixels while it changes. Frames of another size are ones the
   * recording scaled, which say nothing of the size of text.
   */
  windows: readonly { width: number; height: number }[];
}

/** One terminal in one frame. */
export interface SeenTerminal {
  /** The room the panel gives the terminal, in pixels. */
  room: { left: number; width: number; height: number };
  /** Whether something lies over part of the panel, as another one does that opens out of it. */
  isCovered: boolean;
  /** Which of `cells` fits best, and the pixels an edge of a block is off its cell's at most. */
  cell: number;
  error: number;
  /** The cells of each row: 1 for a block, 0 for none. */
  rows: string[];
}

export interface SeenFrame {
  /** Milliseconds since the first frame, and on the clock of Chromium's processes. */
  at: number;
  ticks: number;
  /** In the order of `paddings`; null for one that is not in the frame. */
  terminals: (SeenTerminal | null)[];
}

class Plane {
  constructor(
    private readonly data: Uint8Array,
    private readonly stride: number,
    readonly width: number,
    readonly height: number,
  ) {}

  at(x: number, y: number): number {
    return this.data[y * this.stride + x]!;
  }
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The box of pixels with a padding's brightness, each found before the terminals inside it. */
function boxesOf(plane: Plane, paddings: readonly number[]): (Box | null)[] {
  const boxes: (Box | null)[] = paddings.map(() => null);
  for (let y = 0; y < plane.height; y += STEP) {
    for (let x = 0; x < plane.width; x += STEP) {
      const luma = plane.at(x, y);
      for (const [index, padding] of paddings.entries()) {
        if (!near(luma, padding) || !isSolid(plane, x, y, padding)) continue;
        const box = (boxes[index] ??= { left: x, top: y, right: x, bottom: y });
        box.left = Math.min(box.left, x);
        box.right = Math.max(box.right, x);
        box.bottom = y;
      }
    }
  }
  return boxes;
}

/** Whether all around a place has one brightness, as an icon's or a letter's edge does not. */
function isSolid(plane: Plane, x: number, y: number, luma: number): boolean {
  const [left, right] = [Math.max(0, x - REACH), Math.min(plane.width - 1, x + REACH)];
  const [top, bottom] = [Math.max(0, y - REACH), Math.min(plane.height - 1, y + REACH)];
  return [left, x, right].every((at) =>
    [top, y, bottom].every((line) => near(plane.at(at, line), luma)),
  );
}

/** `box`, to the pixel, without the padding. */
function roomIn(
  plane: Plane,
  box: Box,
  luma: number,
  padding: number,
): (Box & { isCovered: boolean }) | null {
  const isPadding = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < plane.width && y < plane.height && near(plane.at(x, y), luma);
  const { left, right, top, bottom } = box;
  const edge = { ...box };
  // Away from the corners, which are round, and at two places: a handle can lie over an edge.
  const between = (from: number, to: number) =>
    [0.5, 0.85].map((share) => Math.round(from + (to - from) * share));
  const first = (from: number, to: number, isAt: (at: number, other: number) => boolean) => {
    const step = Math.sign(to - from);
    for (let at = from; at !== to; at += step) if (isAt(at, 0) || isAt(at, 1)) return at;
    return to;
  };
  const rows = between(top, bottom);
  const columns = between(left, right);
  const atRow = (x: number, which: number) => isPadding(x, rows[which]!);
  const atColumn = (y: number, which: number) => isPadding(columns[which]!, y);
  edge.left = first(Math.max(0, left - MARGIN), left + 4, atRow);
  edge.right = first(Math.min(plane.width - 1, right + MARGIN), right - 4, atRow) + 1;
  edge.top = first(Math.max(0, top - MARGIN), top + 4, atColumn);
  edge.bottom = first(Math.min(plane.height - 1, bottom + MARGIN), bottom - 4, atColumn) + 1;
  const room = {
    left: edge.left + padding,
    right: edge.right - padding,
    top: edge.top + padding,
    bottom: edge.bottom - padding,
  };
  if (room.right <= room.left || room.bottom <= room.top) return null;
  const inside = Math.round(padding / 2);
  const isCovered = [0.1, 0.5, 0.9].some((share) => {
    const x = Math.round(edge.left + (edge.right - edge.left) * share);
    const y = Math.round(edge.top + (edge.bottom - edge.top) * share);
    const sides = [
      [edge.left + inside, y],
      [edge.right - inside, y],
      [x, edge.top + inside],
      [x, edge.bottom - inside],
    ] as const;
    return sides.some(([at, line]) => !isPadding(at, line));
  });
  return { ...room, isCovered };
}

const near = (luma: number, wanted: number): boolean => Math.abs(luma - wanted) <= TOLERANCE;

/**
 * How far the edges of bright runs along a line are from edges of cells, wherever between two
 * pixels the first cell starts.
 */
function errorAlong(length: number, cell: number, lumaAt: (at: number) => number): number {
  let [least, most] = [0, 0];
  let wasBright = lumaAt(0) > BRIGHT;
  for (let at = 1; at < length; at++) {
    const isBright = lumaAt(at) > BRIGHT;
    if (isBright !== wasBright) {
      const offset = at - Math.round(at / cell) * cell;
      least = Math.min(least, offset);
      most = Math.max(most, offset);
    }
    wasBright = isBright;
  }
  return Math.max(most - least - 1, Math.max(-least, most) - 2, 0);
}

function readTerminal(
  plane: Plane,
  room: Box & { isCovered: boolean },
  { cells }: ReaderOptions,
): SeenTerminal {
  const { isCovered } = room;
  const [width, height] = [room.right - room.left, room.bottom - room.top];
  const luma = (x: number, y: number) => plane.at(room.left + x, room.top + y);
  let best: SeenTerminal | null = null;
  for (const [index, cell] of cells.entries()) {
    const columns = Math.floor((width + 1) / cell.width);
    const lines = Math.floor((height + 1) / cell.height);
    const errors: number[] = [];
    const rows: string[] = [];
    for (let line = 0; line < lines; line++) {
      const y = Math.min(height - 1, Math.floor((line + 0.5) * cell.height));
      errors.push(errorAlong(width, cell.width, (x) => luma(x, y)));
      let row = "";
      for (let column = 0; column < columns; column++) {
        row += luma(Math.floor((column + 0.5) * cell.width), y) > BRIGHT ? "1" : "0";
      }
      rows.push(row);
    }
    for (let column = 0; column < columns; column++) {
      const x = Math.floor((column + 0.5) * cell.width);
      errors.push(errorAlong(height, cell.height, (y) => luma(x, y)));
    }
    // Something of the page can lie over a few lines, while a stretched picture is off in most.
    const error =
      errors.toSorted((one, other) => one - other)[Math.floor(errors.length * 0.8)] ?? 0;
    if (!best || error < best.error) {
      best = { room: { left: room.left, width, height }, isCovered, cell: index, error, rows };
    }
  }
  return best!;
}

/** Pictures of the first frames in which text was off its cells, to look at. */
const MAX_PICTURES = 6;
let pictures: { frame: number; png: string }[] = [];

async function keepPicture(plane: Plane, frame: number): Promise<void> {
  const image = new ImageData(plane.width, plane.height);
  const pixels = new Uint32Array(image.data.buffer);
  let at = 0;
  for (let y = 0; y < plane.height; y++) {
    for (let x = 0; x < plane.width; x++) pixels[at++] = 0xff000000 | (plane.at(x, y) * 0x10101);
  }
  const canvas = new OffscreenCanvas(plane.width, plane.height);
  canvas.getContext("2d")!.putImageData(image, 0, 0);
  const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
  pictures.push({ frame, png: bytes.toBase64() });
}

let stopCapture: (() => Promise<void>) | null = null;
let frames: SeenFrame[] = [];
let failure: unknown = null;
let skipped = 0;
/** When the first of the skipped frames came. */
let scaledAt: number | null = null;
let options: ReaderOptions;

const reader = {
  /** Start recording; resolves once frames come. */
  async start(wanted: ReaderOptions): Promise<void> {
    options = wanted;
    frames = [];
    pictures = [];
    failure = null;
    skipped = 0;
    scaledAt = null;
    const { width, height } = wanted;
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 120 }, width: { ideal: width }, height: { ideal: height } },
    });
    const [track] = stream.getVideoTracks();
    const processor = new MediaStreamTrackProcessor({ track: track!, maxBufferSize: 240 });
    const source = processor.readable.getReader();
    const first = Promise.withResolvers<void>();
    let plane: Uint8Array | null = null;
    let startedAt = 0;
    const reading = (async () => {
      for (;;) {
        const { done, value: frame } = await source.read();
        if (done) return;
        try {
          const { width: wide, height: tall } = frame.visibleRect!;
          if (wide > width || tall > height) {
            throw new Error(`Frames are ${wide} by ${tall}, not ${width} by ${height}`);
          }
          if (!wanted.windows.some((size) => size.width === wide && size.height === tall)) {
            skipped++;
            scaledAt ??= (frame.timestamp - startedAt) / 1000;
            continue;
          }
          const bytes = frame.allocationSize();
          if (!plane || plane.length < bytes) plane = new Uint8Array(bytes);
          const [layout] = await frame.copyTo(plane);
          if (frames.length === 0) startedAt = frame.timestamp;
          const picture = new Plane(plane, layout!.stride, wide, tall);
          const at = (frame.timestamp - startedAt) / 1000;
          const terminals = readFrame(picture);
          const isOff = terminals.some((seen) => seen && seen.error > 1 && !seen.isCovered);
          if (wanted.keepsPictures && isOff && pictures.length < MAX_PICTURES) {
            await keepPicture(picture, frames.length);
          }
          frames.push({ at, ticks: frame.timestamp / 1000, terminals });
          first.resolve();
        } catch (error) {
          failure ??= error;
          first.resolve();
        } finally {
          frame.close();
        }
      }
    })();
    stopCapture = async () => {
      track!.stop();
      await reading;
    };
    await first.promise;
  },

  /** The frames since `start`, those before this call only. */
  async stop(): Promise<SeenFrame[]> {
    await stopCapture?.();
    stopCapture = null;
    if (failure !== null) throw new Error("A frame could not be read", { cause: failure });
    return frames;
  },

  pictures: () => pictures,
  scaled: () => ({ skipped, scaledAt }),
};

function readFrame(plane: Plane): (SeenTerminal | null)[] {
  const { paddings, padding } = options;
  return boxesOf(plane, paddings).map((box, index) => {
    const room = box && roomIn(plane, box, paddings[index]!, padding);
    return room && readTerminal(plane, room, options);
  });
}

export type FrameReader = typeof reader;
Object.assign(globalThis, { frameReader: reader });
