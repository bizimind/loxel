/**
 * Standalone PTY traffic emitter spawned inside real Loxel terminals by the benchmark scenarios.
 * Supports:
 *   --mode=tui-60fps [--fps=60] [--duration-ms=10000] [--cols=120] [--rows=36] [--id=<tag>]
 *   --mode=replay --file=<cast.json> [--speed=1] [--loop]
 *   --mode=wide-400x100 --scrollback=50000 --sentinel=<token>
 *   --mode=mixed-scripts
 *   --mode=box-art
 *   --mode=echo (echoes each input byte immediately for input latency measurement)
 *   --mode=flood --lines=5000 --sentinel=<token>
 */
import {
  buildAgentTuiFrame,
  buildBoxAndBlockArtPayload,
  buildMixedScriptsPayload,
  buildWide400x100Payload,
} from "./recording-format";
import { loadRecording, replayRecording } from "./replay-driver";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const prefix = `--${name}=`;
  const found = args.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
};

const mode = flag("mode") ?? "tui-60fps";
const cols = Number(flag("cols") ?? process.stdout.columns ?? 120);
const rows = Number(flag("rows") ?? process.stdout.rows ?? 36);

function writeSync(data: Uint8Array | string): void {
  process.stdout.write(data);
}

if (mode === "tui-60fps") {
  const fps = Number(flag("fps") ?? 60);
  const durationMs = Number(flag("duration-ms") ?? 60_000);
  const intervalMs = Math.max(1, Math.floor(1000 / fps));
  // Pre-build a 60-frame ring of full ANSI TUI frames so 64 concurrent emitters don't burn CPU on
  // string construction while still writing authentic 60fps/20fps TUI traffic over real PTYs.
  const ringFrames = Array.from({ length: 60 }, (_, idx) => buildAgentTuiFrame(idx, cols, rows));
  let frame = 0;
  const start = performance.now();
  // Enter alternate screen for TUI realism
  writeSync("\x1b[?1049h");
  writeSync(ringFrames[0]!);
  frame++;

  const timer = setInterval(() => {
    if (performance.now() - start >= durationMs) {
      clearInterval(timer);
      writeSync("\x1b[?1049l");
      process.exit(0);
    }
    writeSync(ringFrames[frame % ringFrames.length]!);
    frame++;
  }, intervalMs);

  // Keep alive while also echoing stdin if interactive input arrives (for B9 under load!)
  process.stdin.setRawMode?.(true);
  process.stdin.resume();
  process.stdin.on("data", (chunk: Buffer) => {
    if (chunk.includes(0x03)) process.exit(0);
    writeSync(`\x1b[1;1H\x1b[48;2;0;120;255mKEY:${chunk.toString("utf8")}\x1b[0m`);
  });
} else if (mode === "replay") {
  const file = flag("file");
  if (!file) throw new Error("Missing --file=");
  const speed = Number(flag("speed") ?? 1);
  const loop = args.includes("--loop");
  const rec = await loadRecording(file);
  await replayRecording(rec, (chunk) => writeSync(chunk), { speed, loops: loop ? 1_000_000 : 1 });
  // Keep process alive briefly so final frame stays visible
  await Bun.sleep(60_000);
} else if (mode === "wide-400x100") {
  const scrollback = Number(flag("scrollback") ?? 0);
  const sentinel = flag("sentinel") ?? "BENCH_SENTINEL_READY";
  writeSync(buildWide400x100Payload(scrollback, sentinel));
  writeSync(`\x1b]0;${sentinel}\x07`);
  await Bun.sleep(120_000);
} else if (mode === "mixed-scripts") {
  writeSync(buildMixedScriptsPayload());
  await Bun.sleep(120_000);
} else if (mode === "box-art") {
  writeSync(buildBoxAndBlockArtPayload());
  await Bun.sleep(120_000);
} else if (mode === "echo") {
  writeSync("\x1b[2J\x1b[HECHO_READY\r\n");
  process.stdin.setRawMode?.(true);
  process.stdin.resume();
  process.stdin.on("data", (chunk: Buffer) => {
    if (chunk.includes(0x03)) process.exit(0);
    writeSync(`\x1b[1;1H\x1b[2KKEY:${chunk.toString("utf8")}`);
  });
} else if (mode === "flood") {
  const lines = Number(flag("lines") ?? 5000);
  const sentinel = flag("sentinel") ?? "FLOOD_DONE";
  const paceMs = Number(flag("pace-ms") ?? 0);
  const batchSize = 200;
  const parts: string[] = [];
  for (let i = 0; i < lines; i++) {
    parts.push(
      `\x1b[${31 + (i % 6)}m[FLOOD ${String(i).padStart(6, "0")}] ${"A".repeat(80)}\x1b[0m\r\n`,
    );
    if (parts.length >= batchSize) {
      writeSync(parts.join(""));
      parts.length = 0;
      if (paceMs > 0) await Bun.sleep(paceMs);
    }
  }
  if (parts.length > 0) writeSync(parts.join(""));
  writeSync(`\x1b[2J\x1b[H${sentinel}\r\n`);
  writeSync(`\x1b]0;${sentinel}\x07`);
  await Bun.sleep(120_000);
}
