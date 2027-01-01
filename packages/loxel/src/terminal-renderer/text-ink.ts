/**
 * Canvas text is drawn bolder or thinner by its color: Skia has a few renderings of each glyph, and
 * picks one by how light the color is. Which colors share one depends on the platform, so this asks
 * the canvas: it draws a letter in the color and sees which of the known renderings it is.
 */

/** Colors with the same top bits in every channel are drawn alike. */
const BITS = 3;
const UNKNOWN = 0xff;

const bucketOf = (color: number): number =>
  (((color >> 21) & 7) << (BITS * 2)) | (((color >> 13) & 7) << BITS) | ((color >> 5) & 7);

/** The full range of a byte from a channel's top bits. */
const spread = (bits: number): number => (bits << 5) | (bits << 2) | (bits >> 1);

export class TextInk {
  /** Greys that are each drawn differently, from dark to light. */
  readonly greys: readonly number[];
  private readonly letters: readonly number[];
  private readonly byBucket = new Uint8Array(1 << (BITS * 3)).fill(UNKNOWN);

  /** `letterIn` draws a letter in a color, 0xRRGGBB, and returns a number that its shape makes. */
  constructor(private readonly letterIn: (color: number) => number) {
    const greys: number[] = [];
    const letters: number[] = [];
    for (let level = 0; level < 1 << BITS; level++) {
      const grey = spread(level);
      const letter = letterIn(grey * 0x010101);
      if (letters.includes(letter)) continue;
      greys.push(grey);
      letters.push(letter);
    }
    this.greys = greys;
    this.letters = letters;
  }

  /** Which of `greys` text in `color` is drawn like. */
  of(color: number): number {
    const bucket = bucketOf(color);
    const known = this.byBucket[bucket]!;
    return known === UNKNOWN ? (this.byBucket[bucket] = this.ask(bucket)) : known;
  }

  /** Ask for the colors not asked for yet, a few at each step: a colorful screen has hundreds. */
  *warmUp(): Generator<void> {
    for (let bucket = 0; bucket < this.byBucket.length; bucket++) {
      if (this.byBucket[bucket] === UNKNOWN) this.byBucket[bucket] = this.ask(bucket);
      if (bucket % 16 === 0) yield;
    }
  }

  private ask(bucket: number): number {
    const [red, green, blue] = [bucket >> (BITS * 2), (bucket >> BITS) & 7, bucket & 7].map(
      spread,
    ) as [number, number, number];
    const match = this.letters.indexOf(this.letterIn((red << 16) | (green << 8) | blue));
    if (match >= 0) return match;
    // Not drawn like any grey: take the grey as light as it is.
    const light = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    const nearest = this.greys.findLastIndex((grey) => grey <= light);
    return Math.max(0, nearest);
  }
}

let shared: TextInk | undefined;

/** The ink of this thread's canvases. */
export function textInk(): TextInk {
  if (shared) return shared;
  const size = 16;
  const ctx = new OffscreenCanvas(size, size).getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Could not create a canvas to draw text on");
  ctx.font = "14px monospace";
  return (shared = new TextInk((color) => {
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = `#${color.toString(16).padStart(6, "0")}`;
    ctx.fillText("R", 3, 13);
    const { data } = ctx.getImageData(0, 0, size, size);
    let hash = 0;
    for (let at = 3; at < data.length; at += 4) hash = (Math.imul(hash, 31) + data[at]!) | 0;
    return hash;
  }));
}
