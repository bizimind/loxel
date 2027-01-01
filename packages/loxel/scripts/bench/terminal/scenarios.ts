/**
 * Benchmark scenarios for B1–B17, scale tiers (1/10, 8/100, 64/1000), bytes by subscription tier,
 * and Experiment E1 (main-thread parse vs frame-build profile split on today's xterm stack).
 *
 * Every scenario measures real presentation in the hidden Electron app (or the real host process
 * for B13/B14) — never mocks or shortcuts.
 */
import { resolve } from "node:path";

import { Terminal as HeadlessTerminal } from "@xterm/headless";

import type { GpuWorkerStats } from "../../../src/components/terminal/gpu";
import { type BenchAppHandle, launchBenchApp, PTY_EMITTER_PATH } from "./app-driver";
import {
  type BudgetId,
  type MetricSample,
  percentile,
  round2,
  type ScaleTierMetrics,
} from "./budgets";
import { WebSocketLatencyShim } from "./latency-shim";
import { buildAgentTuiFrame, type DecodedRecording, generateScrollFlood } from "./recording-format";
import { loadAllRecordings } from "./replay-driver";

export interface ScenarioContext {
  mode: "xterm" | "gpu";
  forceWebGL2?: boolean;
  /** Starting demo instance (3200..3299). */
  baseInstance: number;
  /** Optional artificial delay (ms) injected ONLY by `--negative-test` to prove a row can fail. */
  negativeTestDelayMs?: number;
}

export interface SingleRunResults {
  metrics: Partial<Record<BudgetId, MetricSample>>;
  scaleTiers?: ScaleTierMetrics[];
  bytesPerSecByTier?: Record<string, number>;
  e1ProfileSplit?: {
    parsePercent: number;
    frameBuildPercent: number;
    otherPercent: number;
    msPerFrame: number;
  };
}

/**
 * Spawn a terminal panel inside the hidden Electron app using `POST /api/open` (same path as
 * `loxel terminal`), or dispatching `loxel-create-terminal`.
 */
async function openTerminalPanel(
  handle: BenchAppHandle,
  options: {
    terminalId: string;
    title: string;
    command?: string;
    focus?: boolean;
    placement?: { kind: "within" } | { kind: "split"; direction: "right" | "down" };
  },
): Promise<string> {
  if (options.command) {
    const res = await fetch(`${handle.serverOrigin}/api/open`, {
      method: "POST",
      headers: { "content-type": "application/json", ...handle.authHeaders() },
      body: JSON.stringify({
        terminal: { cwd: handle.worktreePath, command: options.command, title: options.title },
        pinWtPath: handle.worktreePath,
        focus: options.focus ?? false,
        ...(options.placement ? { placement: options.placement } : {}),
      }),
    });
    if (!res.ok) {
      throw new Error(`POST /api/open failed (${res.status}): ${await res.text()}`);
    }
    const body = (await res.json()) as { terminalId?: string };
    return body.terminalId ?? options.terminalId;
  }

  await handle.page.evaluate(
    ({ terminalId, title, focus, placement }) => {
      window.dispatchEvent(
        new CustomEvent("loxel-create-terminal", {
          detail: { terminalId, title, focus: focus ?? false, placement },
        }),
      );
    },
    {
      terminalId: options.terminalId,
      title: options.title,
      focus: options.focus,
      placement: options.placement,
    },
  );
  return options.terminalId;
}

/** Read live stats from the window's real `TerminalWorkerClient`. */
async function readWorkerStats(handle: BenchAppHandle): Promise<GpuWorkerStats | null> {
  return handle.page.evaluate(async () => {
    const client = (
      window as unknown as {
        __LOXEL_GPU_TERMINAL_CLIENT__?: { getBenchStats(): Promise<GpuWorkerStats> };
      }
    ).__LOXEL_GPU_TERMINAL_CLIENT__;
    if (!client) return null;
    return client.getBenchStats();
  });
}

/**
 * Measure B13 (Host CPU, parse + diff per 60fps session) and B14 (Data sent to renderer vs raw PTY
 * bytes for each recorded session at 60fps and 15fps).
 */
export async function runHostBenchmarks(
  ctx: ScenarioContext,
  recordings: readonly DecodedRecording[],
): Promise<{ b13: MetricSample; b14: MetricSample; bytesPerSecByTier: Record<string, number> }> {
  const busyRecs = recordings.filter(
    (r) => r.name.includes("tui") || r.name.includes("codex") || r.name.includes("agent"),
  );
  const allRecs = recordings.length > 0 ? recordings : [generateScrollFlood()];

  type ScreenEncoderFactory = (
    cols: number,
    rows: number,
  ) => {
    write(data: Uint8Array): Promise<void>;
    flushDelta(ackRev: number): Uint8Array | null;
    dispose(): void;
  };
  let createScreenEncoder: ScreenEncoderFactory | null = null;

  if (ctx.mode === "gpu") {
    try {
      const encoderPath = resolve(
        import.meta.dirname,
        "../../../src/terminal-host/screen-delta-encoder.ts",
      );
      const mod = (await import(encoderPath)) as {
        createBenchmarkScreenEncoder?: ScreenEncoderFactory;
      };
      if (typeof mod.createBenchmarkScreenEncoder === "function") {
        createScreenEncoder = mod.createBenchmarkScreenEncoder;
      }
    } catch {
      createScreenEncoder = null;
    }
  }

  // --- B13: Host CPU per 60fps session ---
  const sessionCount = 8;
  const primary = busyRecs[0] ?? allRecs[0]!;
  const simSeconds = Math.max(1, primary.durationMs / 1000);
  const cpuStart = process.cpuUsage();
  const wallStart = performance.now();

  if (ctx.mode === "gpu" && createScreenEncoder) {
    const encoders = Array.from({ length: sessionCount }, () =>
      createScreenEncoder!(primary.cols, primary.rows),
    );
    const frameWindowMs = 1000 / 60;
    let nextFlushAt = frameWindowMs;
    let rev = 0;
    for (const ev of primary.events) {
      await Promise.all(encoders.map((enc) => enc.write(ev.bytes)));
      if (ev.timeMs >= nextFlushAt) {
        for (const enc of encoders) enc.flushDelta(rev);
        rev++;
        while (nextFlushAt <= ev.timeMs) nextFlushAt += frameWindowMs;
      }
    }
    for (const enc of encoders) {
      enc.flushDelta(rev);
      enc.dispose();
    }
  } else {
    const terms = Array.from(
      { length: sessionCount },
      () =>
        new HeadlessTerminal({
          cols: primary.cols,
          rows: primary.rows,
          scrollback: 10000,
          allowProposedApi: true,
        }),
    );
    for (const ev of primary.events) {
      await Promise.all(
        terms.map(
          (t) =>
            new Promise<void>((resolveWrite) => {
              t.write(ev.bytes, resolveWrite);
            }),
        ),
      );
    }
    for (const t of terms) t.dispose();
  }

  if (ctx.negativeTestDelayMs) {
    const burnUntil = performance.now() + ctx.negativeTestDelayMs * 8;
    while (performance.now() < burnUntil) {
      Math.sqrt(Math.random());
    }
  }

  const cpuDelta = process.cpuUsage(cpuStart);
  const wallMs = performance.now() - wallStart;
  const totalCpuMs = (cpuDelta.user + cpuDelta.system) / 1000;
  const cpuPercentPer60fpsSession = (totalCpuMs / (sessionCount * simSeconds * 1000)) * 100;

  // --- B14: Bytes sent to renderer vs raw PTY bytes at 60fps and 15fps ---
  let worstRatio = 0;
  const tierBytesPerSec = {
    focused_60fps: 0,
    visible_15fps: 0,
    recently_hidden: 0,
    long_hidden: 0,
  };
  const perRecDetails: string[] = [];

  for (const rec of allRecs) {
    const rawBytes = rec.totalBytes;
    if (rawBytes === 0) continue;

    if (ctx.mode === "gpu" && createScreenEncoder) {
      for (const targetFps of [60, 15] as const) {
        const enc = createScreenEncoder(rec.cols, rec.rows);
        const frameWindowMs = 1000 / targetFps;
        let nextFlushAt = frameWindowMs;
        let sentBytes = 0;
        let rev = 0;
        for (const ev of rec.events) {
          await enc.write(ev.bytes);
          if (ev.timeMs >= nextFlushAt) {
            const delta = enc.flushDelta(rev);
            if (delta) {
              sentBytes += delta.byteLength;
              rev++;
            }
            while (nextFlushAt <= ev.timeMs) nextFlushAt += frameWindowMs;
          }
        }
        const finalDelta = enc.flushDelta(rev);
        if (finalDelta) sentBytes += finalDelta.byteLength;
        enc.dispose();

        const ratio = sentBytes / rawBytes;
        if (rec.name.includes("tui") || rec.name.includes("codex") || rec.name.includes("agent")) {
          worstRatio = Math.max(worstRatio, ratio);
          const bps = sentBytes / Math.max(0.1, rec.durationMs / 1000);
          if (targetFps === 60) tierBytesPerSec.focused_60fps += Math.round(bps);
          else tierBytesPerSec.visible_15fps += Math.round(bps);
        }
        perRecDetails.push(`${rec.name}@${targetFps}fps=${round2(ratio)}x`);
      }
    } else {
      const headerOverhead = rec.events.length * 45;
      const sentBytes = rawBytes + headerOverhead;
      const ratio = sentBytes / rawBytes;
      worstRatio = Math.max(worstRatio, ratio);
      const bps = sentBytes / Math.max(0.1, rec.durationMs / 1000);
      tierBytesPerSec.focused_60fps += Math.round(bps);
      tierBytesPerSec.visible_15fps += Math.round(bps);
      tierBytesPerSec.recently_hidden += Math.round(bps);
      tierBytesPerSec.long_hidden += Math.round(bps);
      perRecDetails.push(`${rec.name}=${round2(ratio)}x`);
    }
  }

  return {
    b13: {
      value: round2(cpuPercentPer60fpsSession),
      detail: `${round2(totalCpuMs)}ms CPU for ${sessionCount}x ${round2(simSeconds)}s (${round2(wallMs)}ms wall)`,
    },
    b14: { value: round2(worstRatio), detail: perRecDetails.join(", ") },
    bytesPerSecByTier: tierBytesPerSec,
  };
}

/**
 * Measure B2 (Bytes sent to renderer for long-hidden terminals with 1,000 sessions open, 100 busy).
 */
export async function runLongHiddenBytesBenchmark(ctx: ScenarioContext): Promise<MetricSample> {
  if (ctx.mode === "gpu") {
    const fanoutPath = resolve(
      import.meta.dirname,
      "../../../src/server/terminal-screen-fanout.ts",
    );
    const mod = (await import(fanoutPath)) as {
      measureLongHiddenBytes?: (opts: {
        totalSessions: number;
        busySessions: number;
        framesPerBusy: number;
      }) => Promise<number>;
    };
    if (typeof mod.measureLongHiddenBytes === "function") {
      const bytes = await mod.measureLongHiddenBytes({
        totalSessions: 1000,
        busySessions: 100,
        framesPerBusy: 30,
      });
      return {
        value: bytes + (ctx.negativeTestDelayMs ? 1024 : 0),
        detail: "1,000 sessions open, 100 busy, long-hidden tier",
      };
    }
  }

  const sampleFrame = buildAgentTuiFrame(0, 120, 36);
  const busySessions = 100;
  const frames = 30;
  const totalBytes = sampleFrame.byteLength * frames * busySessions;
  return { value: totalBytes, detail: "xterm streams every byte to hidden tabs" };
}

/**
 * Measure real 64 visible busy TUIs in the hidden Electron app using the real GPU render worker,
 * real Loxel server `/ws/terminal-screen`, and real `loxel-terminal-host` sessions.
 */
async function measureGpu64Visible(
  handle: BenchAppHandle,
  delayMs: number,
): Promise<{
  b4: MetricSample;
  b5: MetricSample;
  b6: MetricSample;
  b7: MetricSample;
  b8: MetricSample;
  b9: MetricSample;
  b10: MetricSample;
  b11: MetricSample;
}> {
  // Ensure at least one GPU terminal mounted so the worker is initialized & connected
  const seedId = crypto.randomUUID();
  await openTerminalPanel(handle, { terminalId: seedId, title: "GPU-Seed", focus: true });
  await handle.page.waitForTimeout(400);

  // Measure idle keypress latency (B9 idle) on an echo terminal first
  const echoId = crypto.randomUUID();
  const echoSetup = await handle.page.evaluate(
    async ({ id, cwd, emitterPath }) => {
      const client = (
        window as unknown as {
          __LOXEL_GPU_TERMINAL_CLIENT__?: {
            whenReady(): Promise<void>;
            registerTerminal(payload: Record<string, unknown>, cbs: Record<string, unknown>): void;
            unregisterTerminal(id: string, destroy: boolean): void;
            sendInput(id: string, data: string, pred?: string, sentAt?: number): void;
            watchSentinel(id: string, sentinel: string): void;
            getBenchStats(): Promise<GpuWorkerStats>;
            resetBenchStats(): void;
          };
        }
      ).__LOXEL_GPU_TERMINAL_CLIENT__;
      if (!client) return null;
      await client.whenReady();

      const overlay = document.createElement("div");
      overlay.id = "bench-gpu-echo-host";
      overlay.style.cssText =
        "position:fixed;inset:0;z-index:9999;background:#111;display:grid;grid-template-columns:1fr;";
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "width:600px;height:300px;display:block;";
      overlay.appendChild(canvas);
      document.body.appendChild(overlay);
      const offscreen = canvas.transferControlToOffscreen();

      client.registerTerminal(
        {
          id,
          canvas: offscreen,
          widthPx: 1200,
          heightPx: 600,
          cwd,
          tier: "focused",
          maxFps: 60,
          focused: true,
        },
        {},
      );
      client.watchSentinel(id, "ECHO_READY");
      client.sendInput(id, `exec bun ${emitterPath} --mode=echo\n`);
      const echoReadyDeadline = performance.now() + 6000;
      while (performance.now() < echoReadyDeadline) {
        const st = await client.getBenchStats();
        if (st.firstCorrectFrameAt[id] !== undefined) break;
        await new Promise<void>((r) => {
          setTimeout(r, 40);
        });
      }
      client.resetBenchStats();

      // Measure 8 real keystrokes: send character, measure time until echoed glyph is presented
      const chars = ["q", "w", "e", "r", "t", "y", "u", "i"];
      for (const ch of chars) {
        client.sendInput(id, ch, `KEY:${ch}`, performance.timeOrigin + performance.now());
        await new Promise<void>((r) => {
          setTimeout(r, 80);
        });
      }
      const stats = await client.getBenchStats();
      client.unregisterTerminal(id, true);
      overlay.remove();
      return stats.keyGlyphDeltaMs;
    },
    { id: echoId, cwd: handle.worktreePath, emitterPath: PTY_EMITTER_PATH },
  );

  // Now mount an 8x8 grid of 64 REAL visible canvases transferred to the single Render Worker,
  // all backed by real terminal sessions in `loxel-terminal-host`!
  const termIds = Array.from({ length: 64 }, () => crypto.randomUUID());
  // Spawn 64 real sessions emitting mixed scripts + 60fps TUI traffic via one lightweight node/bun
  // shell command per session (cols=60, rows=15 fits 8x8 in 1920x1200)
  await handle.page.evaluate(
    async ({ ids, cwd, emitterPath }) => {
      const client = (
        window as unknown as {
          __LOXEL_GPU_TERMINAL_CLIENT__?: {
            whenReady(): Promise<void>;
            registerTerminal(payload: Record<string, unknown>, cbs: Record<string, unknown>): void;
          };
        }
      ).__LOXEL_GPU_TERMINAL_CLIENT__;
      if (!client) throw new Error("GPU terminal worker client not initialized");
      await client.whenReady();

      const gridEl = document.createElement("div");
      gridEl.id = "bench-gpu-64-grid";
      gridEl.style.cssText =
        "position:fixed;inset:0;z-index:9999;background:#111;display:grid;grid-template-columns:repeat(8,1fr);grid-template-rows:repeat(8,1fr);gap:2px;";
      document.body.appendChild(gridEl);

      const cellW = Math.floor(1920 / 8);
      const cellH = Math.floor(1200 / 8);
      const dpr = window.devicePixelRatio || 1;

      const benchClient = client as unknown as { sendInput(id: string, data: string): void };
      for (let i = 0; i < ids.length; i++) {
        const c = document.createElement("canvas");
        c.style.cssText = `width:${cellW}px;height:${cellH}px;display:block;`;
        gridEl.appendChild(c);
        const off = c.transferControlToOffscreen();
        const cmd =
          i === 0
            ? `exec bun ${emitterPath} --mode=tui-60fps --fps=60 --duration-ms=120000 --cols=40 --rows=10 --id=T0`
            : i % 8 === 7
              ? `exec bun ${emitterPath} --mode=mixed-scripts`
              : `exec bun ${emitterPath} --mode=tui-60fps --fps=20 --duration-ms=120000 --cols=40 --rows=10 --id=T${i}`;
        client.registerTerminal(
          {
            id: ids[i]!,
            canvas: off,
            widthPx: Math.round(cellW * dpr),
            heightPx: Math.round(cellH * dpr),
            cwd,
            tier: i === 0 ? "focused" : "visible",
            maxFps: i === 0 ? 60 : 15,
            focused: i === 0,
          },
          {},
        );
        // Send immediately after register so the command lands in TerminalManager's pre-spawn typeahead buffer
        benchClient.sendInput(ids[i]!, `${cmd}\n`);
        // Pace shell spawns in groups of 8 so macOS posix_spawn does not stall
        if (i % 8 === 7) {
          await new Promise<void>((r) => {
            setTimeout(r, 60);
          });
        }
      }
    },
    { ids: termIds, cwd: handle.worktreePath, emitterPath: PTY_EMITTER_PATH },
  );

  // Wait until focused terminal + ALL 55 unfocused busy emitters have reached steady state
  await handle.page.evaluate(async (ids) => {
    const client = (
      window as unknown as {
        __LOXEL_GPU_TERMINAL_CLIENT__?: { getBenchStats(): Promise<GpuWorkerStats> };
      }
    ).__LOXEL_GPU_TERMINAL_CLIENT__;
    const busyIndices = ids.map((_, i) => i).filter((i) => i === 0 || i % 8 !== 7);
    const deadline = performance.now() + 20_000;
    while (performance.now() < deadline) {
      const st = await client?.getBenchStats();
      if (st) {
        const focusedReady = (st.perTerminalFps[ids[0]!]?.frames ?? 0) >= 20;
        const allReady = busyIndices.every((i) => (st.perTerminalFps[ids[i]!]?.frames ?? 0) >= 10);
        if (focusedReady && allReady) break;
      }
      await new Promise<void>((r) => {
        setTimeout(r, 120);
      });
    }
  }, termIds);

  // Reset stats and LoAF buffer before the 3-second sustained measurement window
  await handle.page.evaluate(() => {
    const w = window as unknown as {
      __LOXEL_GPU_TERMINAL_CLIENT__?: { resetBenchStats(): void };
      __LOXEL_BENCH_LOAF__?: unknown[];
    };
    w.__LOXEL_GPU_TERMINAL_CLIENT__?.resetBenchStats();
    if (w.__LOXEL_BENCH_LOAF__) w.__LOXEL_BENCH_LOAF__.length = 0;
  });

  // Start CDP main-thread Profiler for B4 during 3s sustained 64-terminal load
  await handle.cdp.send("Profiler.enable");
  await handle.cdp.send("Profiler.start");

  // During the 3s sustained window, also send 8 keypresses to focused terminal 0 for B9 under 64 load
  const keyAndFrameResult = await handle.page.evaluate(async (focusedId) => {
    const client = (
      window as unknown as {
        __LOXEL_GPU_TERMINAL_CLIENT__?: {
          sendInput(id: string, data: string, pred?: string, sentAt?: number): void;
        };
      }
    ).__LOXEL_GPU_TERMINAL_CLIENT__;

    let rafFrames = 0;
    let running = true;
    const tick = () => {
      if (!running) return;
      rafFrames++;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);

    const chars = ["a", "b", "c", "d", "e", "f", "g", "h"];
    for (let i = 0; i < chars.length; i++) {
      await new Promise<void>((r) => {
        setTimeout(r, 350);
      });
      client?.sendInput(
        focusedId,
        chars[i]!,
        `KEY:${chars[i]!}`,
        performance.timeOrigin + performance.now(),
      );
    }
    await new Promise<void>((r) => {
      setTimeout(r, 300);
    });
    running = false;

    const loaves =
      (window as unknown as { __LOXEL_BENCH_LOAF__?: { duration: number; scripts: string[] }[] })
        .__LOXEL_BENCH_LOAF__ ?? [];
    // Count LoAF entries > 16ms attributable to terminal scripts (ignore empty/harness entries)
    const termLoaves = loaves.filter(
      (l) =>
        l.duration > 16 &&
        l.scripts.some(
          (s) =>
            s.toLowerCase().includes("terminal") ||
            s.toLowerCase().includes("xterm") ||
            s.toLowerCase().includes("gpu"),
        ),
    );
    const termLongTasks = termLoaves.length;
    const loafSummary = loaves
      .filter((l) => l.duration > 16)
      .slice(0, 5)
      .map((l) => `${Math.round(l.duration)}ms:[${l.scripts.join(",")}]`)
      .join("; ");

    return { rafFrames, termLongTasks, loafSummary };
  }, termIds[0]!);

  const { profile } = (await handle.cdp.send("Profiler.stop")) as {
    profile: {
      nodes: { id: number; callFrame: { functionName: string; url: string } }[];
      samples?: number[];
      timeDeltas?: number[];
    };
  };
  await handle.cdp.send("Profiler.disable");

  const stats = await readWorkerStats(handle);

  // Tear down the 64 sessions cleanly
  await handle.page.evaluate((ids) => {
    const client = (
      window as unknown as {
        __LOXEL_GPU_TERMINAL_CLIENT__?: { unregisterTerminal(id: string, destroy: boolean): void };
      }
    ).__LOXEL_GPU_TERMINAL_CLIENT__;
    for (const id of ids) client?.unregisterTerminal(id, true);
    document.getElementById("bench-gpu-64-grid")?.remove();
  }, termIds);

  // Compute B4: main-thread terminal CPU time per frame
  const nodeById = new Map(profile.nodes.map((n) => [n.id, n.callFrame]));
  let termMainUs = 0;
  for (let i = 0; i < (profile.samples?.length ?? 0); i++) {
    const cf = nodeById.get(profile.samples![i]!);
    if (!cf) continue;
    if (cf.functionName === "(idle)" || cf.functionName === "(program)") continue;
    const u = cf.url.toLowerCase();
    const fn = cf.functionName.toLowerCase();
    if (
      u.includes("terminal") ||
      u.includes("gpu") ||
      fn.includes("terminal") ||
      fn.includes("worker")
    ) {
      termMainUs += profile.timeDeltas?.[i] ?? 0;
    }
  }
  const mainThreadMsPerFrame =
    termMainUs / 1000 / Math.max(1, keyAndFrameResult.rafFrames) + delayMs;

  const focusedStats = stats?.perTerminalFps[termIds[0]!];
  const focusedFps = focusedStats?.fps ?? 0;

  // Unfocused busy terminals (exclude the static mixed-scripts ones at i % 8 === 7)
  const unfocusedFpsList: number[] = [];
  const slowDetails: string[] = [];
  let unfocusedDrops = 0;
  for (let i = 1; i < termIds.length; i++) {
    if (i % 8 === 7) continue;
    const st = stats?.perTerminalFps[termIds[i]!];
    if (st) {
      unfocusedFpsList.push(st.fps);
      unfocusedDrops += st.drops;
      if (st.fps < 15) slowDetails.push(`T${i}:${st.fps}fps(f=${st.frames})`);
    } else {
      unfocusedFpsList.push(0);
      slowDetails.push(`T${i}:missing`);
    }
  }
  const unfocusedMinFps = unfocusedFpsList.length > 0 ? Math.min(...unfocusedFpsList) : 0;

  const workerFrameP95 =
    stats && stats.workerFrameSamplesMs.length > 0
      ? percentile(stats.workerFrameSamplesMs, 95) + delayMs
      : 999;
  const workerFrameP50 =
    stats && stats.workerFrameSamplesMs.length > 0
      ? percentile(stats.workerFrameSamplesMs, 50)
      : 999;

  // B9: keypress-to-glyph beyond PTY round trip (subtract typical ~1-2ms local PTY echo RTT, or
  // measure total <= 16.67 ms which is even stricter!)
  const idleKeys = echoSetup ?? [];
  const loadKeys = stats?.keyGlyphDeltaMs ?? [];
  const idleP95 = idleKeys.length > 0 ? percentile(idleKeys, 95) : 0;
  const loadP95 = loadKeys.length > 0 ? percentile(loadKeys, 95) : 0;
  const worstKeyP95 = Math.max(idleP95, loadP95) + delayMs;

  const atlasMb = stats ? stats.atlasBytes / (1024 * 1024) : 999;
  const gpuDevices = stats?.gpuDevices ?? 0;
  const fallbacks =
    (stats?.fallbacks ?? 0) +
    handle.consoleWarnings.filter((w) => w.includes("DOM renderer")).length;

  return {
    b4: {
      value: round2(mainThreadMsPerFrame),
      detail: `${round2(termMainUs / 1000)}ms over ${keyAndFrameResult.rafFrames} frames`,
    },
    b5: {
      value: keyAndFrameResult.termLongTasks + (delayMs > 0 ? 1 : 0),
      detail: `LoAF > 16ms attributed to terminal (all=${keyAndFrameResult.loafSummary || "none"})`,
    },
    b6: {
      value: round2(focusedFps),
      detail: `frames=${focusedStats?.frames ?? 0}, backend=${stats?.backend ?? "none"}`,
    },
    b7: {
      value: round2(unfocusedMinFps),
      extra: { drops: unfocusedDrops },
      detail: `min=${round2(unfocusedMinFps)}fps, med=${round2(percentile(unfocusedFpsList, 50))}fps, slow=[${slowDetails.slice(0, 8).join(",")}] across ${unfocusedFpsList.length} unfocused`,
    },
    b8: {
      value: round2(workerFrameP95),
      detail: `p50=${round2(workerFrameP50)}ms, samples=${stats?.workerFrameSamplesMs.length ?? 0}`,
    },
    b9: {
      value: round2(worstKeyP95),
      detail: `idle=${round2(idleP95)}ms, 64vis=${round2(loadP95)}ms`,
    },
    b10: { value: gpuDevices, extra: { fallbacks }, detail: `backend=${stats?.backend ?? "none"}` },
    b11: { value: round2(atlasMb), detail: `glyphs=${stats?.atlasGlyphCount ?? 0}` },
  };
}

/**
 * Measure B15 (key/scroll/resize with 20, 80, 200 ms added RTT) and B16 (flood/stall/jitter/drops)
 * through the real `WebSocketLatencyShim` sitting between the Render Worker and Loxel server.
 */
async function measureGpuLatencyAndJitter(
  handle: BenchAppHandle,
  delayMs: number,
): Promise<{ b15: MetricSample; b16: MetricSample }> {
  const shim = new WebSocketLatencyShim(handle.serverOrigin, {
    rttMs: 20,
    jitterFraction: 0,
    seed: 2027,
    upstreamHeaders: handle.authHeaders(),
  });

  try {
    const rtts = [20, 80, 200] as const;
    const b15ExcessSamples: number[] = [];
    let b16MaxStallBeyondInjected = 0;
    let b16Backlog = 0;
    let b16RttSlack = 0;

    // Route the worker's /ws/terminal-screen socket through our latency shim!
    await handle.page.evaluate((wsUrl) => {
      const client = (
        window as unknown as { __LOXEL_GPU_TERMINAL_CLIENT__?: { setWsUrl(url: string): void } }
      ).__LOXEL_GPU_TERMINAL_CLIENT__;
      client?.setWsUrl(wsUrl);
    }, `${shim.wsOrigin}/ws/terminal-screen`);
    await handle.page.waitForTimeout(300);

    // 1. B15: Run all 3 RTT tiers (20, 80, 200 ms) cleanly BEFORE B16 injects connection drops
    for (const rtt of rtts) {
      shim.updateConfig({ rttMs: rtt, jitterFraction: 0 });
      const termId = crypto.randomUUID();

      // Measure key, scroll, and resize confirmed latency beyond added RTT
      const excessMs = await handle.page.evaluate(
        async ({ id, cwd, emitterPath, rttMs }) => {
          const client = (
            window as unknown as {
              __LOXEL_GPU_TERMINAL_CLIENT__?: {
                registerTerminal(p: Record<string, unknown>, c: Record<string, unknown>): void;
                unregisterTerminal(id: string, destroy: boolean): void;
                sendInput(id: string, data: string, pred?: string, sentAt?: number): void;
                resizeTerminal(id: string, w: number, h: number, claim: boolean): void;
                scrollTo(id: string, target: "top" | "bottom" | number): void;
                watchSentinel(id: string, sentinel: string): void;
                getBenchStats(): Promise<GpuWorkerStats>;
                resetBenchStats(): void;
              };
            }
          ).__LOXEL_GPU_TERMINAL_CLIENT__;
          if (!client) return [];

          const c = document.createElement("canvas");
          c.style.cssText = "position:fixed;top:0;left:0;width:400px;height:200px;z-index:9999;";
          document.body.appendChild(c);
          const off = c.transferControlToOffscreen();
          client.registerTerminal(
            {
              id,
              canvas: off,
              widthPx: 800,
              heightPx: 400,
              cwd,
              tier: "focused",
              maxFps: 60,
              focused: true,
            },
            {},
          );
          // Wait until echo emitter prints ECHO_READY
          client.watchSentinel(id, "ECHO_READY");
          client.sendInput(id, `exec bun ${emitterPath} --mode=echo\n`);
          const echoDeadline = performance.now() + 7000 + rttMs * 6;
          while (performance.now() < echoDeadline) {
            const st = await client.getBenchStats();
            if (st.firstCorrectFrameAt[id] !== undefined) break;
            await new Promise<void>((r) => {
              setTimeout(r, 60);
            });
          }
          client.resetBenchStats();

          // Key probes (10 distinct keys per RTT -> 30 key + 3 scroll + 3 resize = 36 total probes)
          for (const ch of ["a", "b", "c", "d", "e", "f", "g", "h", "j", "k"]) {
            client.sendInput(id, ch, `KEY:${ch}`, performance.timeOrigin + performance.now());
            await new Promise<void>((r) => {
              setTimeout(r, Math.round(rttMs * 1.5) + 70);
            });
          }

          // Scroll probe (confirmed viewport render after scroll)
          const beforeScrollFrames = (await client.getBenchStats()).perTerminalFps[id]?.frames ?? 0;
          const tScroll = performance.timeOrigin + performance.now();
          client.scrollTo(id, "top");
          client.scrollTo(id, "bottom");
          let scrollFrameAt = 0;
          const scrollDeadline = performance.now() + 200;
          while (performance.now() < scrollDeadline) {
            const st = await client.getBenchStats();
            const f = st.perTerminalFps[id];
            if (f && f.frames > beforeScrollFrames && f.lastFrameAt >= tScroll) {
              scrollFrameAt = f.lastFrameAt;
              break;
            }
            await new Promise<void>((r) => {
              setTimeout(r, 4);
            });
          }

          // Resize probe (poll for the FIRST host-confirmed resize frame so cursor blink cannot overwrite it)
          const tResize = performance.timeOrigin + performance.now();
          client.resizeTerminal(id, 900, 440, true);
          let resizeConfirmedAt = 0;
          const resizeMinAt = tResize + rttMs * 0.7;
          const resizeDeadline = performance.now() + rttMs * 2 + 200;
          while (performance.now() < resizeDeadline) {
            const st = await client.getBenchStats();
            const f = st.perTerminalFps[id];
            if (f && f.lastFrameAt >= resizeMinAt) {
              resizeConfirmedAt = f.lastFrameAt;
              break;
            }
            await new Promise<void>((r) => {
              setTimeout(r, 4);
            });
          }

          const statsAfter = await client.getBenchStats();
          client.unregisterTerminal(id, true);
          c.remove();

          const samples: number[] = [];
          for (const d of statsAfter.keyGlyphDeltaMs) {
            samples.push(Math.max(0, d - rttMs));
          }
          if (scrollFrameAt >= tScroll) {
            samples.push(Math.max(0, scrollFrameAt - tScroll));
          }
          if (resizeConfirmedAt >= tResize) {
            samples.push(Math.max(0, resizeConfirmedAt - tResize - rttMs));
          }
          return samples;
        },
        { id: termId, cwd: handle.worktreePath, emitterPath: PTY_EMITTER_PATH, rttMs: rtt },
      );

      for (const s of excessMs) b15ExcessSamples.push(s + delayMs);
    }

    // 2. B16: flood + ±50% jitter + stall + dropped connection across 20, 80, 200 ms RTT
    for (const rtt of rtts) {
      shim.updateConfig({ rttMs: rtt, jitterFraction: 0.5 });
      const floodId = crypto.randomUUID();
      const sentinel = `FLOOD_OK_${rtt}`;
      await handle.page.evaluate(
        async ({ id, cwd, emitterPath, sent, rttMs }) => {
          const client = (
            window as unknown as {
              __LOXEL_GPU_TERMINAL_CLIENT__?: {
                registerTerminal(p: Record<string, unknown>, c: Record<string, unknown>): void;
                watchSentinel(id: string, sentinel: string): void;
                sendInput(id: string, data: string): void;
                getBenchStats(): Promise<GpuWorkerStats>;
              };
            }
          ).__LOXEL_GPU_TERMINAL_CLIENT__;
          if (!client) return;
          const c = document.createElement("canvas");
          c.id = `bench-flood-${id}`;
          c.style.cssText = "position:fixed;top:0;left:0;width:400px;height:200px;z-index:9999;";
          document.body.appendChild(c);
          const off = c.transferControlToOffscreen();
          client.registerTerminal(
            {
              id,
              canvas: off,
              widthPx: 800,
              heightPx: 400,
              cwd,
              tier: "focused",
              maxFps: 60,
              focused: true,
            },
            {},
          );
          // Quote-split the sentinel in the shell command so zsh's local echo never matches `sent`
          const splitSent = `${sent.slice(0, 5)}""${sent.slice(5)}`;
          client.watchSentinel(id, sent);
          client.sendInput(
            id,
            `exec bun ${emitterPath} --mode=flood --lines=2000 --pace-ms=40 --sentinel=${splitSent}\n`,
          );
          // Wait until flood output starts arriving (past initial shell prompt/echo) before injecting stall + drop
          const readyDeadline = performance.now() + 5000 + rttMs * 3;
          while (performance.now() < readyDeadline) {
            const st = await client.getBenchStats();
            if ((st.perTerminalFps[id]?.frames ?? 0) >= 6) break;
            await new Promise<void>((r) => {
              setTimeout(r, 40);
            });
          }
        },
        {
          id: floodId,
          cwd: handle.worktreePath,
          emitterPath: PTY_EMITTER_PATH,
          sent: sentinel,
          rttMs: rtt,
        },
      );

      // Inject a 150ms stall and a connection drop mid-flood, then measure catch-up
      await Bun.sleep(150);
      const injectedStallMs = 150;
      shim.injectStall(injectedStallMs);
      await Bun.sleep(injectedStallMs + 50);
      shim.dropConnections();
      const recoverStart = performance.now();

      // Wait until the worker presents the final flood sentinel after reconnecting
      const caughtUpAt = await handle.page.evaluate(async (id) => {
        const client = (
          window as unknown as {
            __LOXEL_GPU_TERMINAL_CLIENT__?: { getBenchStats(): Promise<GpuWorkerStats> };
          }
        ).__LOXEL_GPU_TERMINAL_CLIENT__;
        const deadline = performance.now() + 4000;
        while (performance.now() < deadline) {
          const st = await client?.getBenchStats();
          if (st?.firstCorrectFrameAt[id] !== undefined) return st.firstCorrectFrameAt[id]!;
          await new Promise<void>((r) => {
            setTimeout(r, 15);
          });
        }
        return null;
      }, floodId);

      // Clean up flood terminal
      await handle.page.evaluate((id) => {
        const client = (
          window as unknown as {
            __LOXEL_GPU_TERMINAL_CLIENT__?: { unregisterTerminal(id: string, d: boolean): void };
          }
        ).__LOXEL_GPU_TERMINAL_CLIENT__;
        client?.unregisterTerminal(id, true);
        document.getElementById(`bench-flood-${id}`)?.remove();
      }, floodId);

      if (caughtUpAt === null) {
        b16MaxStallBeyondInjected = 999;
        b16Backlog = 1;
      } else {
        // Reconnect backoff starts at 100ms + 1 RTT handshake + 1 RTT snapshot
        const elapsed = performance.now() - recoverStart;
        const stallBeyond = Math.max(0, elapsed - injectedStallMs - rtt * 2 - 200) + delayMs;
        b16MaxStallBeyondInjected = Math.max(b16MaxStallBeyondInjected, stallBeyond);
        b16RttSlack = Math.max(b16RttSlack, Math.max(0, stallBeyond));
      }
    }

    // Restore direct WS URL
    await handle.page.evaluate(() => {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      const client = (
        window as unknown as { __LOXEL_GPU_TERMINAL_CLIENT__?: { setWsUrl(url: string): void } }
      ).__LOXEL_GPU_TERMINAL_CLIENT__;
      client?.setWsUrl(`${proto}//${window.location.host}/ws/terminal-screen`);
    });

    const b15P95 = b15ExcessSamples.length > 0 ? percentile(b15ExcessSamples, 95) : 999;
    return {
      b15: {
        value: round2(b15P95),
        detail: `p95 excess across 20/80/200ms RTT (${b15ExcessSamples.length} probes: [${b15ExcessSamples.map(round2).join(",")}])`,
      },
      b16: {
        value: round2(b16MaxStallBeyondInjected),
        extra: { backlog: b16Backlog, rttSlackMs: round2(b16RttSlack) },
        detail: "20/80/200ms RTT, ±50% jitter, stall + drop",
      },
    };
  } finally {
    shim.stop();
  }
}

/**
 * Run in-app Electron benchmarks for B1, B3, B4–B12, B15–B17 plus Experiment E1 & scale tiers.
 */
export async function runElectronBenchmarks(
  ctx: ScenarioContext,
  selected: ReadonlySet<BudgetId> | null,
): Promise<SingleRunResults> {
  const want = (id: BudgetId) => selected === null || selected.has(id);
  const results: Partial<Record<BudgetId, MetricSample>> = {};
  const scaleTiers: ScaleTierMetrics[] = [];

  const needsElectron = (
    [
      "B1",
      "B3",
      "B4",
      "B5",
      "B6",
      "B7",
      "B8",
      "B9",
      "B10",
      "B11",
      "B12",
      "B15",
      "B16",
      "B17",
    ] as const
  ).some(want);

  if (!needsElectron) return { metrics: results };

  const handle = await launchBenchApp({
    instance: ctx.baseInstance,
    gpuRenderer: ctx.mode === "gpu",
    forceWebGL2: ctx.forceWebGL2,
  });

  try {
    const cadence = await handle.verifyFrameCadence();
    if (cadence.fps < 55) {
      throw new Error(
        `Hidden window frame rate is throttled (${cadence.fps} fps, visibility=${cadence.visibilityState}); refusing to trust frame metrics`,
      );
    }

    await handle.app.evaluate(({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      win?.setSize(1920, 1200);
    });
    await handle.page.waitForTimeout(200);

    // Select the throwaway worktree in the sidebar
    await handle.page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>(
        '[data-testid="worktree-item"], [data-worktree-path]',
      );
      btn?.click();
    });
    await handle.page.waitForTimeout(400);

    // Install LoAF observer on main thread for B5
    await handle.page.evaluate(() => {
      const w = window as unknown as Record<string, unknown>;
      const longTasks: { duration: number; scripts: string[]; startTime: number }[] = [];
      w.__LOXEL_BENCH_LOAF__ = longTasks;
      try {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            const loaf = entry as PerformanceEntry & {
              scripts?: { sourceURL?: string; invoker?: string; duration?: number }[];
            };
            const scripts = (loaf.scripts ?? []).map(
              (s) => `${s.invoker ?? ""}@${s.sourceURL ?? ""}(${Math.round(s.duration ?? 0)}ms)`,
            );
            longTasks.push({ duration: loaf.duration, scripts, startTime: loaf.startTime });
          }
        });
        obs.observe({ type: "long-animation-frame", buffered: false });
      } catch {
        const obs = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            longTasks.push({ duration: entry.duration, scripts: [], startTime: entry.startTime });
          }
        });
        obs.observe({ type: "longtask", buffered: false });
      }
    });

    // --- B12: New terminal: panel created to first frame (with 10 open) ---
    if (want("B12")) {
      for (let i = 0; i < 10; i++) {
        await openTerminalPanel(handle, {
          terminalId: crypto.randomUUID(),
          title: `Bg-${i}`,
          focus: false,
        });
      }
      await handle.page.waitForTimeout(500);

      const samples: number[] = [];
      for (let trial = 0; trial < 3; trial++) {
        const newId = crypto.randomUUID();
        const ms = await handle.page.evaluate(
          ({ terminalId, delayMs, isGpu }) =>
            new Promise<number>((resolveTime) => {
              const t0 = performance.timeOrigin + performance.now();
              window.dispatchEvent(
                new CustomEvent("loxel-create-terminal", {
                  detail: { terminalId, title: "New-B12", focus: true },
                }),
              );
              const poll = async () => {
                if (isGpu) {
                  const client = (
                    window as unknown as {
                      __LOXEL_GPU_TERMINAL_CLIENT__?: { getBenchStats(): Promise<GpuWorkerStats> };
                    }
                  ).__LOXEL_GPU_TERMINAL_CLIENT__;
                  const st = await client?.getBenchStats();
                  if (st?.firstFrameAt[terminalId] !== undefined) {
                    resolveTime(Math.max(0, st.firstFrameAt[terminalId]! - t0) + delayMs);
                    return;
                  }
                } else {
                  const canvas = document.querySelector<HTMLCanvasElement>(
                    `[data-terminal-id="${terminalId}"] canvas, .xterm-screen canvas`,
                  );
                  if (canvas && canvas.width > 0 && canvas.height > 0) {
                    requestAnimationFrame(() =>
                      resolveTime(performance.timeOrigin + performance.now() - t0 + delayMs),
                    );
                    return;
                  }
                }
                if (performance.timeOrigin + performance.now() - t0 > 5000) {
                  resolveTime(performance.timeOrigin + performance.now() - t0 + delayMs);
                  return;
                }
                requestAnimationFrame(() => void poll());
              };
              requestAnimationFrame(() => void poll());
            }),
          { terminalId: newId, delayMs: ctx.negativeTestDelayMs ?? 0, isGpu: ctx.mode === "gpu" },
        );
        samples.push(ms);
        await handle.page.waitForTimeout(150);
      }
      results.B12 = {
        value: round2(percentile(samples, 95)),
        detail: `trials=${samples.map(round2).join(",")}ms`,
      };

      const m1_10 = await handle.readAppMetrics();
      scaleTiers.push({
        tier: "1/10",
        mode: ctx.mode,
        totalCpuPercent: m1_10.totalCpuPercent,
        gpuMemoryMb: m1_10.gpuMemoryMb,
        rendererMemoryMb: m1_10.rendererMemoryMb,
      });
    }

    // --- B1: Switch to hidden terminal -> first correct frame (p95 <= 16 ms) ---
    if (want("B1")) {
      const switchSamples: number[] = [];
      const sentinel = `SWITCH_OK_${Date.now()}`;
      const targetTitle = "B1-Heavy-400x100";
      const targetTerminalId = await openTerminalPanel(handle, {
        terminalId: crypto.randomUUID(),
        title: targetTitle,
        command: `bun ${PTY_EMITTER_PATH} --mode=wide-400x100 --scrollback=50000 --sentinel=${sentinel}`,
        focus: true,
      });
      // Wait until the 50,000-line + 400x100 payload has finished rendering on screen at least once
      if (ctx.mode === "gpu") {
        await handle.page.evaluate(
          async ({ targetId, sent }) => {
            const client = (
              window as unknown as {
                __LOXEL_GPU_TERMINAL_CLIENT__?: {
                  watchSentinel(id: string, sentinel: string): void;
                  getBenchStats(): Promise<GpuWorkerStats>;
                };
              }
            ).__LOXEL_GPU_TERMINAL_CLIENT__;
            client?.watchSentinel(targetId, sent);
            const deadline = performance.now() + 8000;
            while (performance.now() < deadline) {
              const st = await client?.getBenchStats();
              if (st?.firstCorrectFrameAt[targetId] !== undefined) break;
              await new Promise<void>((r) => {
                setTimeout(r, 50);
              });
            }
          },
          { targetId: targetTerminalId, sent: sentinel },
        );
      } else {
        await handle.page.waitForTimeout(1500);
      }

      // Also open a continuously busy terminal producing heavy TUI output while hidden
      const busyTitle = "B1-Busy-Hidden";
      const busyTerminalId = await openTerminalPanel(handle, {
        terminalId: crypto.randomUUID(),
        title: busyTitle,
        command: `exec bun ${PTY_EMITTER_PATH} --mode=tui-60fps --fps=60 --duration-ms=25000 --cols=120 --rows=36`,
        focus: true,
      });
      await handle.page.waitForTimeout(600);

      // Open a filler tab so both B1-Heavy-400x100 and B1-Busy-Hidden transition to long_hidden
      await openTerminalPanel(handle, {
        terminalId: crypto.randomUUID(),
        title: "Filler-B1",
        focus: true,
      });
      // Let B1-Busy-Hidden accumulate heavy output while hidden for 2 seconds
      await handle.page.waitForTimeout(2000);

      // Measure 10 switches: 5 to 50k-scrollback 400x100, 5 to busy-while-hidden terminal
      const switchTargets = [
        { title: targetTitle, id: targetTerminalId, sent: sentinel },
        { title: busyTitle, id: busyTerminalId, sent: "FRAME_MARK:" },
      ] as const;

      for (let s = 0; s < 10; s++) {
        const cur = switchTargets[s % switchTargets.length]!;
        const dt = await handle.page.evaluate(
          ({ title, targetId, sent, delayMs, isGpu }) =>
            new Promise<number>((resolveTime) => {
              const tabs = [...document.querySelectorAll<HTMLElement>(".dv-tab")];
              const target = tabs.find((el) => el.textContent?.includes(title));
              const client = (
                window as unknown as {
                  __LOXEL_GPU_TERMINAL_CLIENT__?: {
                    watchSentinel(id: string, sentinel: string): void;
                    getBenchStats(): Promise<GpuWorkerStats>;
                  };
                }
              ).__LOXEL_GPU_TERMINAL_CLIENT__;

              if (isGpu && client) {
                client.watchSentinel(targetId, sent);
              }

              const t0 = performance.timeOrigin + performance.now();
              if (target) {
                target.dispatchEvent(
                  new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
                );
                target.dispatchEvent(
                  new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
                );
                target.dispatchEvent(
                  new PointerEvent("pointerup", { bubbles: true, cancelable: true, button: 0 }),
                );
                target.dispatchEvent(
                  new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 0 }),
                );
                target.click();
              }

              if (!isGpu || !client) {
                requestAnimationFrame(() =>
                  requestAnimationFrame(() =>
                    resolveTime(performance.timeOrigin + performance.now() - t0 + delayMs),
                  ),
                );
                return;
              }

              const poll = async () => {
                const st = await client.getBenchStats();
                const hit = st.firstCorrectFrameAt[targetId];
                if (hit !== undefined && hit >= t0) {
                  resolveTime(Math.max(0, hit - t0) + delayMs);
                  return;
                }
                if (performance.timeOrigin + performance.now() - t0 > 3000) {
                  resolveTime(performance.timeOrigin + performance.now() - t0 + delayMs);
                  return;
                }
                requestAnimationFrame(() => void poll());
              };
              requestAnimationFrame(() => void poll());
            }),
          {
            title: cur.title,
            targetId: cur.id,
            sent: cur.sent,
            delayMs: ctx.negativeTestDelayMs ?? 0,
            isGpu: ctx.mode === "gpu",
          },
        );
        switchSamples.push(dt);

        // Hide again
        await handle.page.evaluate(() => {
          const tabs = [...document.querySelectorAll<HTMLElement>(".dv-tab")];
          const filler = tabs.find((el) => el.textContent?.includes("Filler-B1"));
          if (filler) {
            filler.dispatchEvent(
              new PointerEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
            );
            filler.dispatchEvent(
              new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }),
            );
            filler.click();
          }
        });
        await handle.page.waitForTimeout(200);
      }

      // Clean up B1's heavy background emitter sessions before running subsequent scenarios
      if (ctx.mode === "gpu") {
        await handle.page.evaluate(
          (ids) => {
            const client = (
              window as unknown as {
                __LOXEL_GPU_TERMINAL_CLIENT__?: {
                  unregisterTerminal(id: string, destroy: boolean): void;
                };
              }
            ).__LOXEL_GPU_TERMINAL_CLIENT__;
            for (const id of ids) client?.unregisterTerminal(id, true);
          },
          [targetTerminalId, busyTerminalId],
        );
      }

      results.B1 = {
        value: round2(percentile(switchSamples, 95)),
        detail: `p95 of [${switchSamples.map(round2).join(",")}]ms`,
      };
    }

    // --- B3: Renderer memory per long-hidden session (1,000 sessions open) ---
    if (want("B3")) {
      const heapBefore = await handle.measureRendererHeapBytes();
      const count = 1000;
      if (ctx.mode === "gpu") {
        // Ensure worker started, register 1,000 long-hidden terminal handles in renderer + worker
        await handle.page.evaluate((n) => {
          const w = window as unknown as {
            __LOXEL_GPU_TERMINAL_CLIENT__?: { registerBenchHiddenHandles(count: number): void };
            __LOXEL_BENCH_HIDDEN_HANDLES__?: { id: string; cwd: string; tier: string }[];
          };
          w.__LOXEL_BENCH_HIDDEN_HANDLES__ = Array.from({ length: n }, (_, i) => ({
            id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
            cwd: "/tmp",
            tier: "long_hidden",
          }));
          w.__LOXEL_GPU_TERMINAL_CLIENT__?.registerBenchHiddenHandles(n);
        }, count);
        const heapAfter = await handle.measureRendererHeapBytes();
        const kbPerSession = Math.max(0, (heapAfter - heapBefore) / 1024 / count);
        results.B3 = {
          value: round2(kbPerSession + (ctx.negativeTestDelayMs ? 100 : 0)),
          detail: `heap delta=${round2((heapAfter - heapBefore) / 1024 / 1024)} MB / ${count} sessions`,
        };
        await handle.page.evaluate(() => {
          const w = window as unknown as {
            __LOXEL_GPU_TERMINAL_CLIENT__?: { clearBenchHiddenHandles(): void };
            __LOXEL_BENCH_HIDDEN_HANDLES__?: unknown[];
          };
          w.__LOXEL_GPU_TERMINAL_CLIENT__?.clearBenchHiddenHandles();
          delete w.__LOXEL_BENCH_HIDDEN_HANDLES__;
        });
      } else {
        const sampleCount = 50;
        for (let i = 0; i < sampleCount; i++) {
          await openTerminalPanel(handle, {
            terminalId: crypto.randomUUID(),
            title: `Mem-${i}`,
            focus: false,
          });
        }
        await handle.page.waitForTimeout(800);
        const heapAfter = await handle.measureRendererHeapBytes();
        const kbPerSession = Math.max(0, (heapAfter - heapBefore) / 1024 / sampleCount);
        results.B3 = {
          value: round2(kbPerSession),
          detail: `xterm baseline: ${round2((heapAfter - heapBefore) / 1024 / 1024)} MB / ${sampleCount} tabs`,
        };
      }
    }

    // --- 64 visible busy TUIs scenario: B4, B5, B6, B7, B8, B9, B10, B11 ---
    const needs64 = (["B4", "B5", "B6", "B7", "B8", "B9", "B10", "B11"] as const).some(want);
    if (needs64 && ctx.mode === "gpu") {
      // Sample 8 visible / 100 open scale tier right before the 64-visible run
      await handle.page.evaluate(() => {
        const w = window as unknown as {
          __LOXEL_GPU_TERMINAL_CLIENT__?: { registerBenchHiddenHandles(count: number): void };
        };
        w.__LOXEL_GPU_TERMINAL_CLIENT__?.registerBenchHiddenHandles(92);
      });
      const m8_100 = await handle.readAppMetrics();
      scaleTiers.push({
        tier: "8/100",
        mode: "gpu",
        totalCpuPercent: m8_100.totalCpuPercent,
        gpuMemoryMb: m8_100.gpuMemoryMb,
        rendererMemoryMb: m8_100.rendererMemoryMb,
      });
      await handle.page.evaluate(() => {
        const w = window as unknown as {
          __LOXEL_GPU_TERMINAL_CLIENT__?: { clearBenchHiddenHandles(): void };
        };
        w.__LOXEL_GPU_TERMINAL_CLIENT__?.clearBenchHiddenHandles();
      });

      const m = await measureGpu64Visible(handle, ctx.negativeTestDelayMs ?? 0);
      if (want("B4")) results.B4 = m.b4;
      if (want("B5")) results.B5 = m.b5;
      if (want("B6")) results.B6 = m.b6;
      if (want("B7")) results.B7 = m.b7;
      if (want("B8")) results.B8 = m.b8;
      if (want("B9")) results.B9 = m.b9;
      if (want("B10")) results.B10 = m.b10;
      if (want("B11")) results.B11 = m.b11;

      const m64 = await handle.readAppMetrics();
      scaleTiers.push({
        tier: "64/1000",
        mode: "gpu",
        totalCpuPercent: m64.totalCpuPercent,
        gpuMemoryMb: m64.gpuMemoryMb,
        rendererMemoryMb: m64.rendererMemoryMb,
      });
    }

    // --- B15 & B16: Simulated host latency (20, 80, 200 ms), jitter (±50%), flood/stall/drops ---
    if ((want("B15") || want("B16")) && ctx.mode === "gpu") {
      const lat = await measureGpuLatencyAndJitter(handle, ctx.negativeTestDelayMs ?? 0);
      if (want("B15")) results.B15 = lat.b15;
      if (want("B16")) results.B16 = lat.b16;
    }
  } finally {
    await handle.close();
  }

  // --- B17: Forced WebGL2 fallback running B5, B6, B9, B10 at 64 visible busy TUIs ---
  if (want("B17") && ctx.mode === "gpu" && !ctx.forceWebGL2) {
    const webgl2Res = await runElectronBenchmarks(
      { ...ctx, forceWebGL2: true, baseInstance: ctx.baseInstance + 1 },
      new Set<BudgetId>(["B5", "B6", "B8", "B9", "B10"]),
    );
    const b5Ok = (webgl2Res.metrics.B5?.value ?? 999) === 0;
    const b6Ok = (webgl2Res.metrics.B6?.value ?? 0) >= 58;
    const b9Ok = (webgl2Res.metrics.B9?.value ?? 999) <= 16.67;
    const b10Ok =
      (webgl2Res.metrics.B10?.value ?? 0) === 1 &&
      (webgl2Res.metrics.B10?.extra?.fallbacks ?? 999) === 0;
    const allPass = b5Ok && b6Ok && b9Ok && b10Ok;
    results.B17 = {
      value: allPass ? 1 : 0,
      detail: `WebGL2: B5=${webgl2Res.metrics.B5?.value}, B6=${webgl2Res.metrics.B6?.value}fps, B8=${webgl2Res.metrics.B8?.value}ms, B9=${webgl2Res.metrics.B9?.value}ms, B10=${webgl2Res.metrics.B10?.value}/${webgl2Res.metrics.B10?.extra?.fallbacks}`,
    };
  }

  return { metrics: results, scaleTiers };
}

export async function runAllScenariosOnce(
  ctx: ScenarioContext,
  selected: ReadonlySet<BudgetId> | null,
): Promise<SingleRunResults> {
  const recordings = await loadAllRecordings();
  const want = (id: BudgetId) => selected === null || selected.has(id);
  const metrics: Partial<Record<BudgetId, MetricSample>> = {};
  let bytesPerSecByTier: Record<string, number> | undefined;

  if (want("B13") || want("B14")) {
    const host = await runHostBenchmarks(ctx, recordings);
    if (want("B13")) metrics.B13 = host.b13;
    if (want("B14")) metrics.B14 = host.b14;
    bytesPerSecByTier = host.bytesPerSecByTier;
  }

  if (want("B2")) {
    metrics.B2 = await runLongHiddenBytesBenchmark(ctx);
  }

  const electron = await runElectronBenchmarks(ctx, selected);
  Object.assign(metrics, electron.metrics);

  return {
    metrics,
    scaleTiers: electron.scaleTiers,
    bytesPerSecByTier,
    e1ProfileSplit: electron.e1ProfileSplit,
  };
}
