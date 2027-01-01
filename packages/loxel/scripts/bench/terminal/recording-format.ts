/**
 * Recorded terminal session format (.cast.json) and synthetic PTY load generators covering every
 * edge case in PLAN.md: 60fps full-screen redraws, scroll floods, 256/truecolor churn, CJK + emoji,
 * bidi text, box/block art, and 400x100 wide screens with 50,000-line scrollback.
 */
import { z } from "zod";

export const RecordingEventSchema = z.tuple([
  /** Milliseconds since recording start. */
  z.number().nonnegative(),
  /** Base64-encoded raw PTY output bytes. */
  z.string(),
]);

export const TerminalRecordingSchema = z.object({
  version: z.literal(1),
  name: z.string(),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  durationMs: z.number().nonnegative(),
  totalBytes: z.number().int().nonnegative(),
  events: z.array(RecordingEventSchema),
});

export type TerminalRecording = z.infer<typeof TerminalRecordingSchema>;

export interface DecodedRecordingEvent {
  timeMs: number;
  bytes: Uint8Array;
}

export interface DecodedRecording {
  name: string;
  cols: number;
  rows: number;
  durationMs: number;
  totalBytes: number;
  events: DecodedRecordingEvent[];
}

export function decodeRecording(recording: TerminalRecording): DecodedRecording {
  return {
    name: recording.name,
    cols: recording.cols,
    rows: recording.rows,
    durationMs: recording.durationMs,
    totalBytes: recording.totalBytes,
    events: recording.events.map(([timeMs, b64]) => ({
      timeMs,
      bytes: Buffer.from(b64, "base64"),
    })),
  };
}

export function encodeRecording(decoded: DecodedRecording): TerminalRecording {
  return {
    version: 1,
    name: decoded.name,
    cols: decoded.cols,
    rows: decoded.rows,
    durationMs: decoded.durationMs,
    totalBytes: decoded.totalBytes,
    events: decoded.events.map((e) => [
      Math.round(e.timeMs * 100) / 100,
      Buffer.from(e.bytes).toString("base64"),
    ]),
  };
}

/** Verify a recording does not leak personal paths, emails, or account info before committing. */
export function findRecordingPii(
  recording: TerminalRecording,
  extraForbidden: readonly string[] = [],
): string[] {
  const hits: string[] = [];
  const text = recording.events
    .map(([, b64]) => Buffer.from(b64, "base64").toString("utf8"))
    .join("");
  const patterns: { label: string; regex: RegExp }[] = [
    { label: "macOS /Users/<name> path", regex: /\/Users\/(?!example\b|demo\b)[A-Za-z0-9._-]+/ },
    {
      label: "email address",
      regex: /[A-Za-z0-9._%+-]+@(?!example\.com\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/,
    },
    { label: "API token", regex: /\b(?:sk-ant-|sk-proj-|ghp_|gho_)[A-Za-z0-9_-]{12,}\b/ },
  ];
  for (const { label, regex } of patterns) {
    if (regex.test(text)) hits.push(label);
  }
  for (const term of extraForbidden) {
    if (term.length >= 3 && text.includes(term)) hits.push(`forbidden term "${term}"`);
  }
  return hits;
}

const textEncoder = new TextEncoder();

const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

/**
 * Generate a single realistic agent-TUI frame (Claude Code / Codex style) with box-drawing borders,
 * truecolor syntax-highlighted diff lines, spinner, and status footer.
 */
export function buildAgentTuiFrame(frameIndex: number, cols = 120, rows = 36): Uint8Array {
  const spin = SPINNER[frameIndex % SPINNER.length]!;
  const inner = Math.max(20, cols - 2);
  const topBorder = `\x1b[38;2;120;130;160m╭${"─".repeat(inner)}╮\x1b[0m`;
  const midBorder = `\x1b[38;2;120;130;160m├${"─".repeat(inner)}┤\x1b[0m`;
  const botBorder = `\x1b[38;2;120;130;160m╰${"─".repeat(inner)}╯\x1b[0m`;

  const lines: string[] = [];
  // Cursor home + hide cursor during update + reset
  lines.push("\x1b[?25l\x1b[H");
  lines.push(topBorder);
  const header = ` ${spin} Agent · frame=${String(frameIndex).padStart(6, "0")} · Editing src/renderer/gpu-pipeline.ts `;
  lines.push(
    `\x1b[38;2;120;130;160m│\x1b[1;38;2;230;240;255m${header.slice(0, inner).padEnd(inner)}\x1b[0;38;2;120;130;160m│\x1b[0m`,
  );
  lines.push(midBorder);

  const bodyRows = Math.max(4, rows - 6);
  for (let r = 0; r < bodyRows; r++) {
    const lineNo = frameIndex + r + 1;
    const isAdd = (lineNo + frameIndex) % 7 === 0;
    const isDel = (lineNo + frameIndex) % 11 === 0;
    const bg = isAdd
      ? "\x1b[48;2;22;52;34m"
      : isDel
        ? "\x1b[48;2;58;24;28m"
        : "\x1b[48;2;24;26;32m";
    const sign = isAdd ? "\x1b[38;2;110;231;140m+" : isDel ? "\x1b[38;2;248;113;113m-" : " ";
    const num = `\x1b[38;2;105;115;135m${String(lineNo).padStart(5, " ")} `;
    const code = `const cell_${r} = encodeRun(row[${r}], styleId=${(frameIndex * 3 + r) % 64}); // tick ${frameIndex}`;
    const rawVisible = ` ${String(lineNo).padStart(5, " ")} ${code}`;
    const pad = Math.max(0, inner - rawVisible.length);
    const trimmedCode =
      rawVisible.length > inner ? code.slice(0, Math.max(0, inner - 7)) : code + " ".repeat(pad);
    lines.push(
      `\x1b[38;2;120;130;160m│${bg}${sign}${num}\x1b[38;2;212;220;242m${trimmedCode}\x1b[0;38;2;120;130;160m│\x1b[0m`,
    );
  }

  lines.push(midBorder);
  const progressWidth = Math.max(10, Math.min(30, inner - 40));
  const filled = frameIndex % (progressWidth + 1);
  const bar = `${"█".repeat(filled)}${"░".repeat(progressWidth - filled)}`;
  const footer = ` [${bar}] ${(frameIndex * 137) % 9999} tok · 60fps · FRAME_MARK:${frameIndex} `;
  lines.push(
    `\x1b[38;2;120;130;160m│\x1b[2;38;2;180;192;215m${footer.slice(0, inner).padEnd(inner)}\x1b[0;38;2;120;130;160m│\x1b[0m`,
  );
  lines.push(botBorder);
  lines.push("\x1b[?25h");

  return textEncoder.encode(lines.join("\r\n"));
}

/** Generate a synthetic 60fps full-screen redraw recording. */
export function generateFullScreen60fps(
  durationMs = 3000,
  cols = 120,
  rows = 36,
): DecodedRecording {
  const frameInterval = 1000 / 60;
  const count = Math.max(1, Math.floor(durationMs / frameInterval));
  const events: DecodedRecordingEvent[] = [];
  let totalBytes = 0;
  for (let i = 0; i < count; i++) {
    const bytes = buildAgentTuiFrame(i, cols, rows);
    events.push({ timeMs: i * frameInterval, bytes });
    totalBytes += bytes.byteLength;
  }
  return { name: "synthetic-fullscreen-60fps", cols, rows, durationMs, totalBytes, events };
}

/** Generate a rapid scroll flood (e.g. build log / test runner / cat huge file). */
export function generateScrollFlood(
  linesCount = 5000,
  durationMs = 1000,
  cols = 120,
  rows = 36,
): DecodedRecording {
  const chunksCount = 60;
  const linesPerChunk = Math.max(1, Math.ceil(linesCount / chunksCount));
  const events: DecodedRecordingEvent[] = [];
  let totalBytes = 0;
  let lineNo = 0;
  for (let c = 0; c < chunksCount && lineNo < linesCount; c++) {
    const batch: string[] = [];
    for (let j = 0; j < linesPerChunk && lineNo < linesCount; j++, lineNo++) {
      const color = 31 + (lineNo % 6);
      batch.push(
        `\x1b[${color}m[LOG ${String(lineNo).padStart(6, "0")}]\x1b[0m Compiling module src/bench/item_${lineNo}.ts -> dist/item_${lineNo}.js (${(lineNo * 31) % 997}ms)\r\n`,
      );
    }
    const bytes = textEncoder.encode(batch.join(""));
    events.push({ timeMs: (c / chunksCount) * durationMs, bytes });
    totalBytes += bytes.byteLength;
  }
  return { name: "synthetic-scroll-flood", cols, rows, durationMs, totalBytes, events };
}

/** Generate 256-color and 24-bit RGB truecolor churn. */
export function generateColorChurn(frames = 60, cols = 100, rows = 30): DecodedRecording {
  const events: DecodedRecordingEvent[] = [];
  let totalBytes = 0;
  for (let f = 0; f < frames; f++) {
    const out: string[] = ["\x1b[H"];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if ((r + f) % 2 === 0) {
          const idx = (c + r * 7 + f * 3) % 256;
          out.push(`\x1b[38;5;${idx};48;5;${255 - idx}m#`);
        } else {
          const rr = (c * 5 + f * 7) % 256;
          const gg = (r * 9 + f * 3) % 256;
          const bb = ((c + r) * 4 + f * 11) % 256;
          out.push(`\x1b[38;2;${rr};${gg};${bb}m@`);
        }
      }
      if (r < rows - 1) out.push("\x1b[0m\r\n");
    }
    out.push("\x1b[0m");
    const bytes = textEncoder.encode(out.join(""));
    events.push({ timeMs: (f * 1000) / 60, bytes });
    totalBytes += bytes.byteLength;
  }
  return {
    name: "synthetic-color-churn",
    cols,
    rows,
    durationMs: (frames * 1000) / 60,
    totalBytes,
    events,
  };
}

/** Mixed scripts: Latin, Cyrillic, Greek, CJK wide, emoji, combining marks, Hebrew & Arabic bidi. */
export function buildMixedScriptsPayload(): Uint8Array {
  const lines = [
    "\x1b[2J\x1b[H\x1b[1m=== Mixed Scripts & Unicode Atlas Corpus ===\x1b[0m",
    "Latin: The quick brown fox jumps over the lazy dog 0123456789 !@#$%^&*()",
    "Combining: e\u0301 a\u0308 n\u0303 o\u0302 u\u0300 Z\u0301\u0327 c\u0327 s\u030c",
    "Cyrillic: Привет мир — быстрая бурая лисица прыгает через ленивую собаку",
    "Greek: Καλημέρα κόσμε — αβγδεζηθικλμνξοπρστυφχψω ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩ",
    "CJK JP: 東京の空は青く、日本語のターミナル描画をテストしています。漢字仮名交じり",
    "CJK ZH: 中文宽字符对齐测试：终端渲染器性能基准与字形图集缓存验证",
    "CJK KR: 한글 가나다라마바사 아자차카타파하 터미널 렌더링 테스트",
    "Emoji: 🚀🔥✨🎉💻🧪📦🔍✅❌⚠️🛠️🌊🦊🐙🤖👨‍👩‍👧‍👦🏳️‍🌈👍🏽",
    "Hebrew (bidi): שלום עולם — בדיקת טקסט דו-כיווני (RTL) עם [סוגריים] ו-12345",
    "Arabic (bidi): مرحبا بالعالم — اختبار النص ثنائي الاتجاه (العربية) مع الأرقام 67890",
    "Table bidi: │ שלום │ مرحبا │ hello │ 東京 │ 🚀 │",
    "Styles: \x1b[1mBold\x1b[0m \x1b[2mDim\x1b[0m \x1b[3mItalic\x1b[0m \x1b[4mUnderline\x1b[0m \x1b[4:3mCurly\x1b[0m \x1b[9mStrike\x1b[0m \x1b[7mInverse\x1b[0m \x1b[53mOverline\x1b[0m",
    "Dim contrast: \x1b[2mSecondary muted text on default background\x1b[0m | \x1b[30;41mBlack on Red\x1b[0m | \x1b[37;47mWhite on White\x1b[0m",
  ];
  return textEncoder.encode(lines.join("\r\n") + "\r\n");
}

/** Box-drawing and block-element art (including Claude Code mascot style quadrants/eighths). */
export function buildBoxAndBlockArtPayload(): Uint8Array {
  const lines = [
    "\x1b[2J\x1b[H",
    "┌─────────┬─────────┬─────────┐  ╔═════════╦═════════╗  ╭─────────╮",
    "│ Box Art │ Heavy ┃ │ Double  │  ║ Panel A ║ Panel B ║  │ Rounded │",
    "├─────────┼───────╂─┼─────────┤  ╠═════════╬═════════╣  │  Card   │",
    "│ ▀▄█▌▐░▒▓│ ▁▂▃▄▅▆▇█│ ▏▎▍▌▋▊▉█│  ║ ▛▀▀▜    ║ ▞▚▙▟    ║  ╰─────────╯",
    "└─────────┴─────────┴─────────┘  ╚═════════╩═════════╝",
    "\x1b[38;2;217;119;87m   ▐▛███▜▌   \x1b[0m  Claude-style seamless block mascot",
    "\x1b[38;2;217;119;87m  ▝▜█████▛▘  \x1b[0m  Quadrants: ▖ ▗ ▘ ▙ ▚ ▛ ▜ ▝ ▞ ▟",
    "\x1b[38;2;217;119;87m    ▘▘ ▝▝    \x1b[0m  Shades: ░░░░▒▒▒▒▓▓▓▓████",
    "Braille: ⠁⠂⠃⠄⠅⠆⠇⠈⠉⠊⠋⠌⠍⠎⠏⣿⣾⣽⣻⢿⡿⣟⣯",
    "Powerline: \x1b[30;44m main \x1b[34;42m\x1b[30;42m ✓ 12 \x1b[32;49m\x1b[0m",
  ];
  return textEncoder.encode(lines.join("\r\n") + "\r\n");
}

/** Generate a dense 400x100 screen payload + optional N lines of scrollback, ending with a sentinel. */
export function buildWide400x100Payload(scrollbackLines: number, sentinel: string): Uint8Array {
  const chunks: string[] = [];
  if (scrollbackLines > 0) {
    const lineTemplate = "X".repeat(80);
    for (let i = 0; i < scrollbackLines; i++) {
      chunks.push(`SB-${String(i).padStart(6, "0")} ${lineTemplate}\r\n`);
    }
  }
  chunks.push("\x1b[2J\x1b[H");
  for (let r = 0; r < 100; r++) {
    const prefix = `R${String(r).padStart(3, "0")} ${r === 0 || r === 99 ? sentinel : "WIDE_CELL_BENCH"} `;
    const color = 31 + (r % 6);
    const fill = "0123456789abcdef".repeat(26).slice(0, Math.max(0, 400 - prefix.length));
    chunks.push(`\x1b[${color}m${prefix}${fill}\x1b[0m${r < 99 ? "\r\n" : ""}`);
  }
  return textEncoder.encode(chunks.join(""));
}
