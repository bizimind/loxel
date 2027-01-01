/**
 * Compares terminals drawn from streamed screens with the ones xterm.js draws, pixel by pixel:
 *
 *   bun scripts/bench-terminal/goldens.ts [--out <dir>] [--only <page>] [--scale 2] [--theme dark]
 *
 * Each page of the corpus is shown by both renderers at 1x, 1.5x and 2x, in the dark and the light
 * theme, with bidirectional text on and off. Prints the pixels that differ by more than `TOLERANCE`,
 * and writes the pictures of those pages to `--out`, with the differences marked. Fails when a page
 * differs more than it did when a person last looked at it (`REVIEWED`).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { Rig, type RigOptions } from "./rig";
import { syntheticRecording } from "./synthetic";

const { values } = parseArgs({
  options: {
    out: { type: "string" },
    only: { type: "string" },
    scale: { type: "string" },
    theme: { type: "string" },
  },
});

/** Of 255, in any channel: blending on the GPU rounds differently from a canvas. */
const TOLERANCE = 4;
const SIZE = { width: 1100, height: 640 };

const swatches = (codes: readonly number[], prefix: string) =>
  codes.map((code) => `\x1b[${prefix}${code}m Aa${code} \x1b[0m`).join("");
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);
const chars = (from: number, to: number) => String.fromCodePoint(...range(from, to));
const synthetic = (name: "redraw" | "truecolor" | "unicode" | "bidi" | "art") =>
  new TextDecoder()
    .decode(syntheticRecording(name, 100, 20).chunks[0]!.data)
    .replaceAll("\x1b[?2026h", "")
    .replaceAll("\x1b[?2026l", "");

const PAGES: Record<string, string> = {
  text: synthetic("redraw"),
  "true color": synthetic("truecolor"),
  "CJK, emoji and combining marks": synthetic("unicode"),
  "right-to-left text": synthetic("bidi"),
  "block and box art": [
    chars(0x2500, 0x2560),
    chars(0x2560, 0x25a0),
    "╔══╦══╗  ┌──┬──┐  ╭──┬──╮  ┏━━┳━━┓  ▐▛███▜▌ ▝▜█████▛▘",
    "║┌─╨─┐║  │╔═╧═╗│  │╒═╪═╕│  ┃┌─╂─┐┃  ▗▄▄▄▄▖ ░▒▓█▓▒░",
    "╚══╩══╝  └──┴──┘  ╰──┴──╯  ┗━━┻━━┛  ▁▂▃▄▅▆▇█ ▏▎▍▌▋▊▉█",
    synthetic("art").slice(0, 3000),
  ].join("\r\n"),
  powerline: `${chars(0xe0a0, 0xe0a4)} ${chars(0xe0b0, 0xe0c0)}  \x1b[44m x \x1b[34;42m\ue0b0 y \x1b[32;49m\ue0b0\x1b[0m`,
  attributes: [
    "\x1b[1mbold\x1b[0m \x1b[2mdim\x1b[0m \x1b[3mitalic\x1b[0m \x1b[1;3mboth\x1b[0m \x1b[7minverse\x1b[0m \x1b[8mhidden\x1b[0m \x1b[9mstrike\x1b[0m \x1b[53mover\x1b[0m \x1b[2;7mdim inverse\x1b[0m",
    ...[1, 2, 3, 4, 5].map((style) => `\x1b[4:${style}munderline ${style} gjpqy 漢字\x1b[0m`),
    "\x1b[4;58;2;255;80;80mcolored line\x1b[0m \x1b[4:3;58;5;4mcolored curl\x1b[0m \x1b[4;31mred\x1b[0m \x1b[4;2mdim line\x1b[0m",
    "\x1b]8;;https://a.test\x07a hyperlink\x1b]8;;\x07 \x1b[9;31mstruck 漢字\x1b[0m __ _",
  ].join("\r\n"),
  palette: [
    swatches(range(30, 38), ""),
    swatches(range(90, 98), ""),
    swatches(range(40, 48), ""),
    swatches(range(100, 108), ""),
    swatches(range(30, 38), "1;"),
    swatches(range(30, 38), "2;"),
    swatches(range(30, 38), "7;"),
    ...[16, 52, 88, 124, 160, 196, 232].map((from) => swatches(range(from, from + 12), "38;5;")),
    ...[16, 88, 160, 232].map((from) => swatches(range(from, from + 12), "48;5;")),
    range(40, 48)
      .map((back) =>
        range(30, 38)
          .map((text) => `\x1b[${back};${text}mx\x1b[0m`)
          .join(""),
      )
      .join(" "),
  ].join("\r\n"),
  "fallback fonts": "ไทย ελληνικά кириллица हिन्दी ⏺ ⏵⏵ ✳ ✶ ✻ ✽ ❯ → ⇒ ∀∃∈ ½ ™ ℃ Ⅷ ① ♞ ☂ ⚙ ⠋⠙⠹⠸ ﷽",
};

/**
 * The share of each page's pixels, in percent, that differs for reasons looked at and accepted:
 *
 * - xterm.js drops the faintest edge pixels by comparing colors, this by coverage, so pixels about a
 *   twelfth of the way to the text's color are kept by one and dropped by the other.
 * - Where characters overlap, as wide emoji do their neighbours, xterm.js leaves a fringe of the
 *   background around the upper one. This blends the two.
 * - Where a descender meets its underline, the gap's edge is a little softer.
 */
const REVIEWED: Record<string, number> = {
  text: 0.15,
  "true color": 0.55,
  "CJK, emoji and combining marks": 1.2,
  "right-to-left text": 0.1,
  "block and box art": 0.03,
  powerline: 0.001,
  attributes: 0.06,
  palette: 0.05,
  "fallback fonts": 0.01,
};

interface Difference {
  /** Device pixels the whole picture sits higher than today's. */
  shift: number;
  /** Pixels off by more than the tolerance, and by anything. */
  over: number;
  any: number;
  max: number;
  total: number;
  /** Marks the pixels that are over. */
  picture: string;
}

/**
 * Compare two PNGs, in a page, which can decode them. Where xterm.js's canvas is not a whole number
 * of CSS pixels high, it is rounded up and leaves the extra device pixel empty on top, so the second
 * picture is also compared one pixel lower; `shift` says which one fits.
 */
async function compare(rig: Rig, one: string, other: string): Promise<Difference> {
  return rig.page.evaluate(
    async (first, second, tolerance) => {
      const read = async (data: string) => {
        const blob = await (await fetch(`data:image/png;base64,${data}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [a, b] = [await read(first), await read(second)];
      if (a.width !== b.width || a.height !== b.height) throw new Error("The sizes differ");
      const at = (shift: number) => {
        const marked = new ImageData(a.width, a.height);
        const result = { shift, over: 0, any: 0, max: 0, total: a.width * a.height };
        for (let to = shift * a.width * 4; to < a.data.length; to += 4) {
          const from = to - shift * a.width * 4;
          let worst = 0;
          for (let channel = 0; channel < 3; channel++) {
            worst = Math.max(worst, Math.abs(a.data[to + channel]! - b.data[from + channel]!));
          }
          if (worst > 0) result.any++;
          if (worst > tolerance) result.over++;
          result.max = Math.max(result.max, worst);
          const faint = (a.data[to]! + a.data[to + 1]! + a.data[to + 2]!) / 9;
          marked.data.set(worst > tolerance ? [255, 0, 80, 255] : [faint, faint, faint, 255], to);
        }
        return { result, marked };
      };
      const [level, lower] = [at(0), at(1)];
      const { result, marked } = lower.result.over < level.result.over ? lower : level;
      const canvas = new OffscreenCanvas(a.width, a.height);
      canvas.getContext("2d")!.putImageData(marked, 0, 0);
      const reader = new FileReader();
      const loaded = new Promise((resolve) => {
        reader.addEventListener("load", resolve, { once: true });
      });
      reader.readAsDataURL(await canvas.convertToBlob({ type: "image/png" }));
      await loaded;
      return { ...result, picture: String(reader.result).split(",")[1]! };
    },
    one,
    other,
    TOLERANCE,
  );
}

/** Show `page` and take its picture once it stopped changing. */
async function show(rig: Rig, id: string, page: string): Promise<string> {
  await rig.host.emit([id], `\x1bc\x1b[?25l${page}`);
  await Bun.sleep(300);
  let last = await rig.capture(id);
  for (;;) {
    await Bun.sleep(150);
    const next = await rig.capture(id);
    if (next === last) return next;
    last = next;
  }
}

/** Wait until both terminals have the size of their panels, which are equal. */
async function sameGrid(today: Rig, next: Rig): Promise<void> {
  const deadline = performance.now() + 20_000;
  let sizes: string[] = [];
  while (performance.now() < deadline) {
    const stats = await Promise.all([today.host.stats(), next.host.stats()]);
    const now = stats.map(({ sessions }) => {
      const size = Object.values(sessions)[0];
      return `${size?.cols}x${size?.rows}`;
    });
    // Twice in a row, and not what a terminal starts with.
    if (now[0] === now[1] && now[0] !== "80x24" && now.join() === sizes.join()) return;
    sizes = now;
    await Bun.sleep(300);
  }
  throw new Error(`The grids differ: ${sizes.join(" and ")}`);
}

interface Setup {
  theme: "dark" | "light";
  scale: number;
  bidiText: boolean;
}

/** Compare every page in one setup, on two demo instances from `instance`; the pages that differ. */
async function compareSetup({ theme, scale, bidiText }: Setup, instance: number): Promise<number> {
  const options: Partial<RigOptions> = { window: SIZE, theme, scale, bidiText };
  const rigs: Rig[] = [];
  let differing = 0;
  try {
    const today = await Rig.start({ ...options, path: "xterm", instance });
    rigs.push(today);
    const next = await Rig.start({ ...options, path: "screens", instance: instance + 1 });
    rigs.push(next);
    const [[before = ""], [after = ""]] = [await today.terminalIds(), await next.terminalIds()];
    await sameGrid(today, next);
    for (const [name, page] of Object.entries(PAGES)) {
      if (values.only && name !== values.only) continue;
      // Without right-to-left text the setting changes nothing.
      if (bidiText && !["right-to-left text", "text"].includes(name)) continue;
      const pictures = await Promise.all([show(today, before, page), show(next, after, page)]);
      const { shift, over, any, max, total, picture } = await compare(next, ...pictures);
      const label = `${theme} ${scale}x ${bidiText ? "bidi " : ""}${name}`;
      const share = (count: number) => `${((count / total) * 100).toFixed(3)}%`;
      const isReviewed = (over / total) * 100 <= (REVIEWED[name] ?? 0);
      const verdict = over === 0 ? "same    " : isReviewed ? "reviewed" : "DIFFERS ";
      console.log(
        `${verdict}  ${label}: ${share(over)} over ${TOLERANCE}, ${share(any)} at all, by ${max} at most${shift ? `, ${shift} px higher` : ""}`,
      );
      if (over === 0) continue;
      if (!isReviewed) differing++;
      if (!values.out) continue;
      mkdirSync(values.out, { recursive: true });
      const file = label.replaceAll(/[^a-z0-9.]+/gi, "-");
      const files = { today: pictures[0], next: pictures[1], diff: picture };
      for (const [kind, data] of Object.entries(files)) {
        writeFileSync(join(values.out, `${file}.${kind}.png`), Buffer.from(data, "base64"));
      }
    }
  } finally {
    await Promise.all(rigs.map((rig) => rig.stop()));
  }
  return differing;
}

const scales = values.scale ? [Number(values.scale)] : [1, 1.5, 2];
const themes = values.theme ? [values.theme as "dark" | "light"] : (["dark", "light"] as const);
const setups: Setup[] = themes.flatMap((theme) =>
  scales.flatMap((scale) => [false, true].map((bidiText) => ({ theme, scale, bidiText }))),
);
let failures = 0;
/** Setups compared at once. */
const LANES = 3;
// Every lane runs to its end, so that each stops its apps.
const lanes = await Promise.allSettled(
  Array.from({ length: LANES }, async (_, lane) => {
    for (let setup = setups.shift(); setup; setup = setups.shift()) {
      const differing = await compareSetup(setup, 3010 + lane * 2);
      failures += differing;
    }
  }),
);
for (const lane of lanes) {
  if (lane.status === "fulfilled") continue;
  failures++;
  console.error(lane.reason);
}
console.log(
  failures === 0 ? "No page differs beyond what was reviewed." : `${failures} pages differ.`,
);
process.exit(failures === 0 ? 0 : 1);
