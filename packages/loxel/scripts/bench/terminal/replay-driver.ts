/**
 * Replays recorded `.cast.json` sessions or synthetic recordings into a sink callback at 1x, 4x,
 * or synchronous burst speed, and loads committed recordings from `recordings/`.
 */
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import {
  type DecodedRecording,
  TerminalRecordingSchema,
  decodeRecording,
} from "./recording-format";

export const RECORDINGS_DIR = resolve(import.meta.dirname, "recordings");

export async function loadRecording(filePath: string): Promise<DecodedRecording> {
  const raw: unknown = await Bun.file(filePath).json();
  const parsed = TerminalRecordingSchema.parse(raw);
  return decodeRecording(parsed);
}

export async function loadAllRecordings(): Promise<DecodedRecording[]> {
  let files: string[];
  try {
    files = readdirSync(RECORDINGS_DIR)
      .filter((f) => f.endsWith(".cast.json"))
      .toSorted();
  } catch {
    return [];
  }
  return Promise.all(files.map((f) => loadRecording(resolve(RECORDINGS_DIR, f))));
}

export interface ReplayOptions {
  /** Speed multiplier (1 = real time, 4 = 4x speed). */
  speed?: number;
  /** Repeat the recording continuously until signal aborts or `loops` completes. */
  loops?: number;
  signal?: AbortSignal;
}

/**
 * Replay `recording` calling `emit(chunk)` at the recorded timestamps scaled by `speed`.
 */
export async function replayRecording(
  recording: DecodedRecording,
  emit: (bytes: Uint8Array) => void,
  options: ReplayOptions = {},
): Promise<{ chunks: number; bytes: number }> {
  const speed = options.speed ?? 1;
  const loops = options.loops ?? 1;
  let chunks = 0;
  let bytes = 0;

  for (let loop = 0; loop < loops; loop++) {
    if (options.signal?.aborted) break;
    const loopStart = performance.now();
    for (const event of recording.events) {
      if (options.signal?.aborted) break;
      const targetMs = event.timeMs / speed;
      const waitMs = targetMs - (performance.now() - loopStart);
      if (waitMs > 1) {
        await sleepAbortable(waitMs, options.signal);
        if (options.signal?.aborted) break;
      }
      emit(event.bytes);
      chunks++;
      bytes += event.bytes.byteLength;
    }
  }
  return { chunks, bytes };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return Bun.sleep(ms);
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
