/**
 * Records a real command's PTY output stream with millisecond timestamps into a `.cast.json` file.
 * Checks for personal data (user home path, email, tokens) before writing.
 *
 * Usage:
 *   bun scripts/bench/terminal/recorder.ts --out recordings/my.cast.json --cols 120 --rows 36 -- <cmd...>
 */
import { mkdirSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { dirname, resolve } from "node:path";

import {
  type DecodedRecording,
  type DecodedRecordingEvent,
  encodeRecording,
  findRecordingPii,
} from "./recording-format";

export interface RecordCommandOptions {
  name: string;
  argv: string[];
  cwd: string;
  cols?: number;
  rows?: number;
  env?: Record<string, string>;
  timeoutMs?: number;
}

export async function recordCommand(options: RecordCommandOptions): Promise<DecodedRecording> {
  const cols = options.cols ?? 120;
  const rows = options.rows ?? 36;
  const events: DecodedRecordingEvent[] = [];
  let totalBytes = 0;
  const start = performance.now();

  const proc = Bun.spawn(options.argv, {
    cwd: options.cwd,
    env: {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: "/tmp/loxel-bench-home",
      USER: "demo",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      ...options.env,
    },
    terminal: {
      cols,
      rows,
      data: (_term, data) => {
        const copy = new Uint8Array(data);
        events.push({ timeMs: performance.now() - start, bytes: copy });
        totalBytes += copy.byteLength;
      },
    },
  });

  let timer: ReturnType<typeof setTimeout> | null = null;
  if (options.timeoutMs) {
    timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {
        // already exited
      }
    }, options.timeoutMs);
  }

  try {
    await proc.exited;
  } finally {
    if (timer) clearTimeout(timer);
    try {
      proc.terminal?.close();
    } catch {
      // ignore
    }
  }

  const durationMs = Math.max(
    1,
    events.length > 0 ? events.at(-1)!.timeMs : performance.now() - start,
  );
  return { name: options.name, cols, rows, durationMs, totalBytes, events };
}

export async function saveRecording(
  outPath: string,
  decoded: DecodedRecording,
  extraForbidden: readonly string[] = [],
): Promise<void> {
  const encoded = encodeRecording(decoded);
  const home = homedir();
  const username = userInfo().username;
  const pii = findRecordingPii(encoded, [home, `/Users/${username}`, ...extraForbidden]);
  if (pii.length > 0) {
    throw new Error(`Refusing to save recording ${outPath}: PII detected (${pii.join(", ")})`);
  }
  mkdirSync(dirname(outPath), { recursive: true });
  await Bun.write(outPath, JSON.stringify(encoded));
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const dashIdx = args.indexOf("--");
  if (dashIdx === -1 || dashIdx === args.length - 1) {
    console.error(
      "Usage: bun scripts/bench/terminal/recorder.ts --out <file> [--name <name>] [--cols 120] [--rows 36] [--cwd <dir>] -- <cmd...>",
    );
    process.exit(1);
  }
  const flagArgs = args.slice(0, dashIdx);
  const cmdArgv = args.slice(dashIdx + 1);
  const flag = (k: string): string | undefined => {
    const i = flagArgs.indexOf(k);
    return i >= 0 ? flagArgs[i + 1] : undefined;
  };
  const out = flag("--out");
  if (!out) {
    console.error("Missing --out <file>");
    process.exit(1);
  }
  const cols = Number(flag("--cols") ?? 120);
  const rows = Number(flag("--rows") ?? 36);
  const cwd = resolve(flag("--cwd") ?? process.cwd());
  const name =
    flag("--name") ??
    out
      .split("/")
      .at(-1)
      ?.replace(/\.cast\.json$/, "") ??
    "recording";

  const rec = await recordCommand({ name, argv: cmdArgv, cwd, cols, rows });
  await saveRecording(resolve(out), rec);
  console.log(
    `Recorded ${rec.name}: ${rec.events.length} chunks, ${rec.totalBytes} bytes, ${Math.round(rec.durationMs)} ms -> ${out}`,
  );
}
