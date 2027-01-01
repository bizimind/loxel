/**
 * What streaming a session costs its host, measured in this process: the emulator's parsing, and
 * the capture and encoding of a frame, replayed at a fixed frame rate without waiting.
 */
import { Terminal } from "@xterm/headless";

import {
  type CapturedRow,
  type CapturedScreen,
  ScreenSource,
} from "../../src/terminal-host/screen-source";
import { encodeFrame } from "../../src/terminal-screen/screen-frame";
import { loadRecordings, type Recording } from "./recording";
import { IS_SABOTAGED, sabotageFrame } from "./sabotage";
import { syntheticRecording } from "./synthetic";

export interface StreamCost {
  recording: string;
  fps: number;
  /** Frames sent over the output they came from, in bytes. */
  byteRatio: number;
  framesPerSecond: number;
  /** A core's time to parse, capture and encode at this rate, in percent. */
  cpuPercent: number;
}

function streamCost(recording: Recording, fps: number): StreamCost {
  const { cols, rows, chunks, durationMs, bytes } = recording;
  const terminal = new Terminal({ cols, rows, scrollback: 50_000, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  let base: CapturedScreen | null = null;
  let [sent, frames, next] = [0, 0, 0];
  const startedAt = performance.now();
  for (let at = 0; next < chunks.length; at += 1000 / fps) {
    while (next < chunks.length && chunks[next]!.at <= at) source.parse(chunks[next++]!.data);
    if (source.isMidFrame && next < chunks.length) continue;
    const screen = source.capture();
    if (screen === base) continue;
    if (IS_SABOTAGED) sabotageFrame();
    const frame = encodeFrame(IS_SABOTAGED ? null : base, screen, {
      checksumOf: (row) => (row as CapturedRow).checksum,
    });
    sent += frame.byteLength;
    frames++;
    base = screen;
  }
  const spentMs = performance.now() - startedAt;
  terminal.dispose();
  return {
    recording: recording.name,
    fps,
    byteRatio: sent / bytes,
    framesPerSecond: (frames * 1000) / durationMs,
    cpuPercent: (spentMs / durationMs) * 100,
  };
}

/** A recording with the time between its chunks cut, so that there is a frame at every 1/60 s. */
function withoutIdle(recording: Recording): Recording {
  let at = 0;
  const chunks = recording.chunks.map((chunk, index) => {
    const gap = chunk.at - (recording.chunks[index - 1]?.at ?? 0);
    at += Math.min(gap, 1000 / 60);
    return { at, data: chunk.data };
  });
  return { ...recording, chunks, durationMs: at };
}

export interface HostCosts {
  /** At 60 and at 15 frames a second, at the recorded speed. */
  bytes: StreamCost[];
  /** With a frame at every chance, which real sessions only have in bursts. */
  cpu: StreamCost[];
  /** The worst a program can do: every cell of 120 by 40 changing in every frame. */
  redraw: StreamCost;
}

export function hostCosts(): HostCosts {
  const recordings = loadRecordings();
  // Once without counting, for the compiler.
  for (const recording of recordings) streamCost(recording, 60);
  return {
    bytes: recordings.flatMap((recording) => [60, 15].map((fps) => streamCost(recording, fps))),
    cpu: recordings.map((recording) => streamCost(withoutIdle(recording), 60)),
    redraw: streamCost(syntheticRecording("redraw", 120, 40), 60),
  };
}
