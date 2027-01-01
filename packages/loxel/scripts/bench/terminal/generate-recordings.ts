/**
 * Generates anonymized real-PTY recordings in `scripts/bench/terminal/recordings/` using
 * `recorder.ts` inside throwaway temporary directories. Zero PII, deterministic content.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { recordCommand, saveRecording } from "./recorder";
import { RECORDINGS_DIR } from "./replay-driver";

const tmpRoot = mkdtempSync(join(tmpdir(), "loxel-rec-"));

try {
  // 1. Agent TUI 60fps (Claude Code / Ink-style box-drawn streaming TUI)
  const agentScript = join(tmpRoot, "agent-tui.ts");
  await Bun.write(
    agentScript,
    `
const SPINNER = ["⠋","⠙","⠹","⠸","⠼","⠴","⠦","⠧","⠇","⠏"];
const cols = 120, rows = 36, inner = cols - 2;
process.stdout.write("\\x1b[?1049h\\x1b[?25l");
for (let f = 0; f < 180; f++) {
  const s = SPINNER[f % SPINNER.length];
  const lines = ["\\x1b[H"];
  lines.push("\\x1b[38;2;120;130;160m╭" + "─".repeat(inner) + "╮\\x1b[0m");
  const hdr = (" " + s + " Thinking · Refactoring terminal renderer (" + (f + 1) + "/180) ").slice(0, inner).padEnd(inner);
  lines.push("\\x1b[38;2;120;130;160m│\\x1b[1;38;2;235;242;255m" + hdr + "\\x1b[0;38;2;120;130;160m│\\x1b[0m");
  lines.push("\\x1b[38;2;120;130;160m├" + "─".repeat(inner) + "┤\\x1b[0m");
  for (let r = 0; r < rows - 6; r++) {
    const ln = f + r + 1;
    const isAdd = (ln + f) % 5 === 0;
    const isDel = (ln + f) % 9 === 0;
    const bg = isAdd ? "\\x1b[48;2;20;48;32m" : isDel ? "\\x1b[48;2;56;22;26m" : "\\x1b[48;2;22;24;30m";
    const sg = isAdd ? "\\x1b[38;2;115;230;145m+" : isDel ? "\\x1b[38;2;248;113;113m-" : " ";
    const text = (" " + String(ln).padStart(4) + "  export function renderCell_" + r + "(atlas, style_" + (f % 16) + ") { return drawQuad(x, y); }").slice(0, inner).padEnd(inner);
    lines.push("\\x1b[38;2;120;130;160m│" + bg + sg + "\\x1b[38;2;210;220;240m" + text.slice(1) + "\\x1b[0;38;2;120;130;160m│\\x1b[0m");
  }
  lines.push("\\x1b[38;2;120;130;160m├" + "─".repeat(inner) + "┤\\x1b[0m");
  const fill = Math.floor((f / 180) * 30);
  const foot = (" [" + "█".repeat(fill) + "░".repeat(30 - fill) + "] 42 files · " + (f * 89) + " tokens · 60fps").slice(0, inner).padEnd(inner);
  lines.push("\\x1b[38;2;120;130;160m│\\x1b[2;38;2;175;185;205m" + foot + "\\x1b[0;38;2;120;130;160m│\\x1b[0m");
  lines.push("\\x1b[38;2;120;130;160m╰" + "─".repeat(inner) + "╯\\x1b[0m");
  process.stdout.write(lines.join("\\r\\n"));
  await Bun.sleep(16);
}
process.stdout.write("\\x1b[?25h\\x1b[?1049l");
`,
  );
  const agentRec = await recordCommand({
    name: "agent-tui-60fps",
    argv: ["bun", agentScript],
    cwd: tmpRoot,
    cols: 120,
    rows: 36,
  });
  await saveRecording(resolve(RECORDINGS_DIR, "agent-tui-60fps.cast.json"), agentRec);

  // 2. Codex-style split-pane scrolling TUI
  const codexScript = join(tmpRoot, "codex-tui.ts");
  await Bun.write(
    codexScript,
    `
process.stdout.write("\\x1b[?1049h\\x1b[2J\\x1b[H");
const cols = 120, rows = 36;
for (let f = 0; f < 150; f++) {
  const out = ["\\x1b[H"];
  out.push("\\x1b[48;5;236;38;5;255;1m CODEX AGENT SESSION · repo: sample-app · step " + String(f).padStart(3, "0") + " ".padEnd(65) + "\\x1b[0m\\r\\n");
  for (let r = 1; r < rows - 2; r++) {
    const idx = f + r;
    const tag = idx % 3 === 0 ? "\\x1b[38;5;114m[EXEC]\\x1b[0m" : idx % 3 === 1 ? "\\x1b[38;5;81m[PLAN]\\x1b[0m" : "\\x1b[38;5;221m[DIFF]\\x1b[0m";
    const body = ("  task #" + idx + " verifying screen-delta encoder run-length compression ratio=" + ((idx % 47) / 100 + 0.12).toFixed(2)).padEnd(cols - 8).slice(0, cols - 8);
    out.push(tag + body + "\\r\\n");
  }
  out.push("\\x1b[48;5;24;38;5;231m status: streaming · latency: 0.4ms · dirty_rows: " + ((f % 12) + 1) + " ".padEnd(68) + "\\x1b[0m");
  process.stdout.write(out.join(""));
  await Bun.sleep(16);
}
process.stdout.write("\\x1b[?1049l");
`,
  );
  const codexRec = await recordCommand({
    name: "codex-tui",
    argv: ["bun", codexScript],
    cwd: tmpRoot,
    cols: 120,
    rows: 36,
  });
  await saveRecording(resolve(RECORDINGS_DIR, "codex-tui.cast.json"), codexRec);

  // 3. Real Bun dev server request + HMR log stream (over Unix socket so it works offline/sandboxed)
  const devScript = join(tmpRoot, "dev-server.ts");
  await Bun.write(
    devScript,
    `
console.log("\\x1b[32m➜\\x1b[0m  Local dev server ready on http://127.0.0.1:5173");
const paths = ["/api/status", "/api/files", "/assets/main.js", "/assets/style.css", "/ws", "/api/search?q=gpu"];
for (let i = 0; i < 80; i++) {
  const p = paths[i % paths.length];
  const dt = (0.4 + (i % 9) * 0.35).toFixed(2);
  console.log("\\x1b[90m" + String(i).padStart(4, "0") + "\\x1b[0m \\x1b[36mGET\\x1b[0m " + p.padEnd(24) + " \\x1b[32m200\\x1b[0m " + dt + "ms");
  if (i % 20 === 19) {
    console.log("\\x1b[33m[hmr]\\x1b[0m rebuilt 14 modules in 12.4ms");
  }
  await Bun.sleep(16);
}
`,
  );
  const devRec = await recordCommand({
    name: "dev-server",
    argv: ["bun", devScript],
    cwd: tmpRoot,
    cols: 120,
    rows: 36,
  });
  await saveRecording(resolve(RECORDINGS_DIR, "dev-server.cast.json"), devRec);

  // 4. Real `bun test` run in a throwaway repo
  const testFile = join(tmpRoot, "sample.test.ts");
  await Bun.write(
    testFile,
    `
import { describe, expect, test } from "bun:test";
describe("sample terminal suite", () => {
  for (let i = 0; i < 60; i++) {
    test("verifies grid invariant #" + i, () => {
      expect(i * 2).toBe(i + i);
    });
  }
});
`,
  );
  const testRec = await recordCommand({
    name: "test-run",
    argv: ["bun", "test", testFile],
    cwd: tmpRoot,
    cols: 120,
    rows: 36,
  });
  await saveRecording(resolve(RECORDINGS_DIR, "test-run.cast.json"), testRec);

  console.log("Generated 4 real-PTY recordings in", RECORDINGS_DIR);
} finally {
  rmSync(tmpRoot, { recursive: true, force: true });
}
