/**
 * Generated loads for the edges real sessions rarely reach, sized to the terminal they play in and
 * shaped like recordings, so they replay the same way.
 */
import type { Recording } from "./recording";

const FRAME_MS = 1000 / 60;
const FRAMES = 180;
const textEncoder = new TextEncoder();

/** Small, seeded and repeatable (mulberry32). */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS =
  "const return await import export function screen buffer cursor render terminal session update value index length string number null true false error result".split(
    " ",
  );
const CJK = "端末画面描画速度測定日本語中文字符渲染性能测试한국어터미널";
const EMOJI = ["🚀", "✅", "🔥", "👩‍💻", "🇯🇵", "❤️", "🧪", "⚡"];
const HEBREW = "שלום עולם זהו מסוף עם טקסט מימין לשמאל";
const ARABIC = "مرحبا بالعالم هذا نص من اليمين إلى اليسار";
const ART = "─│┌┐└┘├┤┬┴┼═║╔╗╚╝▀▄█▌▐░▒▓▖▗▘▙▚▛▜▝▞▟⣀⣤⣶⣿⠿⠛⠉";

export type SyntheticName = "redraw" | "truecolor" | "unicode" | "bidi" | "art" | "flood";

/** One row of code-like text in many styles, `cols` cells wide. */
export function styledRow(cols: number, random: () => number): string {
  let row = "";
  let width = 0;
  while (width < cols) {
    const word = WORDS[Math.floor(random() * WORDS.length)]!.slice(0, cols - width);
    const style = random();
    const sgr =
      style < 0.4
        ? `38;5;${16 + Math.floor(random() * 216)}`
        : style < 0.5
          ? "1"
          : style < 0.6
            ? "2"
            : style < 0.65
              ? "3"
              : style < 0.7
                ? "4"
                : style < 0.75
                  ? "7"
                  : "0";
    row += `\x1b[${sgr}m${word}\x1b[0m`;
    width += word.length;
    if (width < cols) {
      row += " ";
      width++;
    }
  }
  return row;
}

function frameRow(name: SyntheticName, cols: number, frame: number, random: () => number): string {
  switch (name) {
    case "truecolor": {
      let row = "";
      for (let x = 0; x < cols; x++) {
        const hue = (x * 3 + frame * 5) % 256;
        row += `\x1b[38;2;${hue};${255 - hue};${(hue * 7) % 256};48;2;${hue >> 2};20;40m${WORDS[x % WORDS.length]![0]}`;
      }
      return `${row}\x1b[0m`;
    }
    case "unicode": {
      let row = "";
      for (let x = 0; x + 2 <= cols; x += 2) {
        const pick = random();
        row +=
          pick < 0.75
            ? CJK[Math.floor(random() * CJK.length)]!
            : pick < 0.85
              ? "e\u0301 "
              : EMOJI[Math.floor(random() * EMOJI.length)]!;
      }
      return row;
    }
    case "bidi":
      return (random() < 0.5 ? HEBREW : ARABIC)
        .repeat(10)
        .slice(frame % 20, (frame % 20) + cols - 1);
    case "art": {
      let row = "";
      for (let x = 0; x < cols; x++) row += ART[Math.floor(random() * ART.length)]!;
      return row;
    }
    case "redraw":
    case "flood":
    default:
      return styledRow(cols, random);
  }
}

/** `name`'s load for a terminal of `cols` by `rows`: three seconds at 60 frames a second. */
export function syntheticRecording(name: SyntheticName, cols: number, rows: number): Recording {
  const random = seededRandom(cols * 1000 + rows);
  const chunks = Array.from({ length: FRAMES }, (_, frame) => {
    let output: string;
    if (name === "flood") {
      output = `${Array.from({ length: 200 }, () => styledRow(cols, random)).join("\r\n")}\r\n`;
    } else {
      // Every row changes in every frame, as when a full-screen program scrolls its view.
      const lines = Array.from({ length: rows }, () => frameRow(name, cols, frame, random));
      output = `\x1b[?2026h\x1b[H${lines.map((line) => `${line}\x1b[K`).join("\r\n")}\x1b[?2026l`;
    }
    return { at: frame * FRAME_MS, data: textEncoder.encode(output) };
  });
  return {
    name,
    title: `Synthetic: ${name}`,
    kind: "output",
    cols,
    rows,
    chunks,
    durationMs: FRAMES * FRAME_MS,
    bytes: chunks.reduce((sum, { data }) => sum + data.byteLength, 0),
  };
}

const SYNTHETIC: readonly string[] = [
  "redraw",
  "truecolor",
  "unicode",
  "bidi",
  "art",
  "flood",
] satisfies SyntheticName[];
export const isSynthetic = (name: string): name is SyntheticName => SYNTHETIC.includes(name);
