/**
 * Correctness suite C7: Soak test.
 *
 * Replays 100 concurrent terminal sessions at 4x speed with constant subscription tier switching
 * (`focused` <-> `visible` <-> `long_hidden`) for 30 minutes (or `--duration-seconds=N` for quick
 * verification). Verifies:
 * 1. Memory stays flat after warm-up (no unbounded growth / leak).
 * 2. Host and client `ScreenGridState` checksums NEVER diverge across all 100 sessions!
 */
import { Terminal as HeadlessTerminal } from "@xterm/headless";

import {
  type ScreenGridState,
  type SubscriptionTier,
  applyScreenFrame,
  computeScreenChecksum,
  createScreenGrid,
  decodeScreenFrame,
} from "../../../src/api/terminal-screen-protocol";
import { SessionScreenDeltaEncoder } from "../../../src/terminal-host/screen-delta-encoder";
import { XtermScreenEngine } from "../../../src/terminal-host/screen-engine";
import { loadAllRecordings } from "./replay-driver";

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const prefix = `--${name}=`;
  const found = args.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
};

const durationSeconds = flag("duration-seconds")
  ? Number(flag("duration-seconds"))
  : Number(flag("duration-minutes") ?? 30) * 60;
const sessionCount = Number(flag("sessions") ?? 100);
const speed = Number(flag("speed") ?? 4);

interface SoakSession {
  id: string;
  emulator: HeadlessTerminal;
  engine: XtermScreenEngine;
  encoder: SessionScreenDeltaEncoder;
  clientGrid: ScreenGridState | null;
  tier: SubscriptionTier;
  recIdx: number;
  eventIdx: number;
}

const recordings = await loadAllRecordings();
if (recordings.length === 0)
  throw new Error("No recordings found in scripts/bench/terminal/recordings");

const sessions: SoakSession[] = Array.from({ length: sessionCount }, (_, i) => {
  const rec = recordings[i % recordings.length]!;
  const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const emulator = new HeadlessTerminal({
    cols: rec.cols,
    rows: rec.rows,
    scrollback: 2000,
    allowProposedApi: true,
  });
  const engine = new XtermScreenEngine(emulator);
  const encoder = new SessionScreenDeltaEncoder(id, engine);
  const tier: SubscriptionTier = i === 0 ? "focused" : i < 16 ? "visible" : "long_hidden";
  if (tier !== "long_hidden") encoder.addSubscriber("client");
  return {
    id,
    emulator,
    engine,
    encoder,
    clientGrid: tier === "long_hidden" ? null : createScreenGrid(rec.cols, rec.rows),
    tier,
    recIdx: i % recordings.length,
    eventIdx: (i * 7) % rec.events.length,
  };
});

function writeAsync(term: HeadlessTerminal, data: Uint8Array): Promise<void> {
  return new Promise((resolve) => {
    term.write(data, resolve);
  });
}

const startMs = performance.now();
const endMs = startMs + durationSeconds * 1000;
const warmupEndMs = startMs + Math.min(120_000, durationSeconds * 1000 * 0.2);

let totalFramesApplied = 0;
let totalSwitches = 0;
let divergences = 0;
let tick = 0;

const memSamplesMb: { elapsedSec: number; rssMb: number; heapMb: number }[] = [];
let nextSampleAt = startMs + Math.min(10_000, Math.max(2000, (durationSeconds * 1000) / 10));

console.log(
  `C7 Soak starting: ${sessionCount} sessions @ ${speed}x speed for ${durationSeconds}s...`,
);

while (performance.now() < endMs) {
  tick++;

  // Advance a batch of sessions at 4x replay pace
  const writes: Promise<void>[] = [];
  for (let i = 0; i < sessionCount; i++) {
    const s = sessions[i]!;
    const rec = recordings[s.recIdx]!;
    // At 4x speed, feed 4 chunks per tick to a subset of sessions
    for (let k = 0; k < speed; k++) {
      const ev = rec.events[s.eventIdx]!;
      s.eventIdx = (s.eventIdx + 1) % rec.events.length;
      writes.push(writeAsync(s.emulator, ev.bytes));
    }
    s.encoder.markDirty();
  }
  await Promise.all(writes);

  // Constant tier switching: rotate focused & visible sessions every tick
  const hideIdx = tick % sessionCount;
  const showIdx = (tick + 17) % sessionCount;
  const toHide = sessions[hideIdx]!;
  if (toHide.tier !== "long_hidden") {
    toHide.tier = "long_hidden";
    toHide.encoder.removeSubscriber("client");
    toHide.clientGrid = null;
    totalSwitches++;
  }
  const toShow = sessions[showIdx]!;
  if (toShow.tier === "long_hidden") {
    toShow.tier = tick % 2 === 0 ? "focused" : "visible";
    toShow.encoder.addSubscriber("client");
    toShow.clientGrid = createScreenGrid(toShow.engine.cols, toShow.engine.rows);
    totalSwitches++;
  }

  // Flush subscribed sessions and assert zero checksum divergence after EVERY ack!
  for (const s of sessions) {
    if (s.tier === "long_hidden" || !s.clientGrid) continue;
    const frame = s.encoder.encodeNextFrame("client");
    if (!frame) continue;
    const decoded = decodeScreenFrame(frame);
    const res = applyScreenFrame(s.clientGrid, decoded);
    if (!res.applied || res.checksumMismatch) {
      divergences++;
      console.error(`DIVERGENCE on ${s.id} rev=${decoded.rev}`);
      break;
    }
    s.encoder.ack("client", decoded.rev);
    if (computeScreenChecksum(s.clientGrid) !== computeScreenChecksum(s.encoder.grid)) {
      divergences++;
      console.error(`CHECKSUM MISMATCH on ${s.id} rev=${decoded.rev}`);
      break;
    }
    totalFramesApplied++;
  }
  if (divergences > 0) break;

  const now = performance.now();
  if (now >= nextSampleAt) {
    Bun.gc(true);
    const mem = process.memoryUsage();
    const sample = {
      elapsedSec: Math.round((now - startMs) / 1000),
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      heapMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    };
    memSamplesMb.push(sample);
    console.log(
      `[C7 ${sample.elapsedSec}s/${durationSeconds}s] rss=${sample.rssMb}MB heap=${sample.heapMb}MB frames=${totalFramesApplied} switches=${totalSwitches} divergences=${divergences}`,
    );
    nextSampleAt = now + Math.min(60_000, Math.max(2000, (durationSeconds * 1000) / 10));
  }

  // Small yield so timer/GC can breathe
  await Bun.sleep(16);
}

for (const s of sessions) {
  s.engine.dispose();
  s.emulator.dispose();
}

// Verify memory flatness after warm-up: final heap must not exceed 1.5x post-warmup heap + 32 MB
const postWarmup = memSamplesMb.filter((s) => s.elapsedSec * 1000 >= warmupEndMs - startMs);
const firstHeap = postWarmup[0]?.heapMb ?? memSamplesMb[0]?.heapMb ?? 0;
const lastHeap = postWarmup.at(-1)?.heapMb ?? memSamplesMb.at(-1)?.heapMb ?? 0;
const growthMb = Math.round((lastHeap - firstHeap) * 10) / 10;
const memFlat = growthMb <= Math.max(32, firstHeap * 0.5);

console.log(
  `\nC7 Soak complete: duration=${Math.round((performance.now() - startMs) / 1000)}s frames=${totalFramesApplied} switches=${totalSwitches} divergences=${divergences} heapWarmup=${firstHeap}MB heapEnd=${lastHeap}MB growth=${growthMb}MB`,
);

if (divergences > 0 || !memFlat) {
  console.error(
    `C7 SOAK FAILED: divergences=${divergences}, memFlat=${memFlat} (growth=${growthMb}MB)`,
  );
  process.exit(1);
}
console.log("C7 SOAK PASSED.");
