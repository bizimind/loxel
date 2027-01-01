/**
 * Hidden Electron app driver for terminal benchmarks.
 *
 * Rules followed (from PLAN.md):
 * - Hidden only (`LOXEL_DEMO_HIDDEN=1`): no visible window, no Dock icon, no native dialogs.
 * - Uses only demo instances 3200..3299 (`LOXEL_DEMO_INSTANCE`).
 * - Never touches `~/.loxel-demo`: creates a tiny throwaway git repo in `/tmp` per session and
 *   registers it via `/api/projects` + `/api/repo-trust`.
 * - Clears `LOXEL_*` and agent env vars via `demoEnv`.
 * - Cleans up all spawned processes, state dir, and temp repo on `close()`.
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { _electron, type CDPSession, type ElectronApplication, type Page } from "@playwright/test";

import type { RepoTrustDecision } from "../../../src/api/repo-trust-model";
import { sessionAuthorization } from "../../../src/session-client";
import { demoEnv, demoServer, demoStateDir, LOXEL_ROOT, MAIN_JS } from "../../demo/demo-app";

export interface BenchAppOptions {
  /** Demo instance between 3200 and 3299. */
  instance: number;
  /** Whether to enable the new GPU terminal renderer setting. */
  gpuRenderer: boolean;
  /** Force the WebGL2 shared-context fallback inside the GPU renderer worker. */
  forceWebGL2?: boolean;
  /** Optional extra environment variables for the Electron process. */
  extraEnv?: Record<string, string>;
}

export interface ProcessMetricsSnapshot {
  totalCpuPercent: number;
  gpuMemoryMb: number;
  rendererMemoryMb: number;
  browserMemoryMb: number;
  processes: { type: string; pid: number; cpuPercent: number; memoryMb: number }[];
}

export interface BenchAppHandle {
  app: ElectronApplication;
  page: Page;
  cdp: CDPSession;
  instance: number;
  serverOrigin: string;
  stateDir: string;
  worktreePath: string;
  consoleWarnings: string[];
  /** Auth headers for talking to this demo instance's server. */
  authHeaders(): Record<string, string>;
  /** Verify the hidden window's rAF really runs at >= 55 Hz before trusting frame metrics. */
  verifyFrameCadence(): Promise<{ fps: number; frames: number; visibilityState: string }>;
  /** Read Electron's `app.getAppMetrics()` for CPU and GPU/renderer memory. */
  readAppMetrics(): Promise<ProcessMetricsSnapshot>;
  /** Force V8 GC and return renderer JS heap used in bytes. */
  measureRendererHeapBytes(): Promise<number>;
  /** Close the Electron app and delete its temp repo & state dir. */
  close(): Promise<void>;
}

const MIN_INSTANCE = 3200;
const MAX_INSTANCE = 3299;

function createTempProject(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "loxel-bench-proj-")));
  const git = (args: string[]) => {
    const res = Bun.spawnSync(["git", ...args], { cwd: dir });
    if (res.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${res.stderr.toString("utf8")}`);
    }
  };
  git(["init", "-b", "main"]);
  git(["config", "user.name", "Bench"]);
  git(["config", "user.email", "bench@example.com"]);
  Bun.write(join(dir, "README.md"), "# Terminal benchmark throwaway repo\n");
  git(["add", "README.md"]);
  git(["commit", "-m", "init"]);
  return dir;
}

export async function launchBenchApp(options: BenchAppOptions): Promise<BenchAppHandle> {
  if (options.instance < MIN_INSTANCE || options.instance > MAX_INSTANCE) {
    throw new Error(`Benchmark demo instance must be in [${MIN_INSTANCE}, ${MAX_INSTANCE}]`);
  }
  const stateDir = demoStateDir(options.instance);
  rmSync(stateDir, { recursive: true, force: true });
  const worktreePath = createTempProject();
  const serverOrigin = demoServer(options.instance);

  const env: Record<string, string> = { ...demoEnv(options.instance, true), ...options.extraEnv };

  const app = await _electron.launch({ args: [MAIN_JS], cwd: LOXEL_ROOT, env });

  const consoleWarnings: string[] = [];

  try {
    const page = await app.firstWindow();
    page.on("console", (msg) => {
      if (msg.type() === "warning" || msg.type() === "error") {
        consoleWarnings.push(`[${msg.type()}] ${msg.text()}`);
      }
    });
    await page.waitForLoadState("domcontentloaded");
    await app.evaluate(({ BrowserWindow }) => {
      for (const win of BrowserWindow.getAllWindows()) win.webContents.setZoomLevel(0);
    });

    const authHeaders = () => sessionAuthorization(stateDir);
    const post = async (path: string, body: object) => {
      const res = await fetch(`${serverOrigin}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", ...authHeaders() },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`POST ${path} failed (${res.status}): ${await res.text()}`);
    };

    // Register & trust our throwaway project (never touching ~/.loxel-demo)
    await post("/api/projects", { path: worktreePath, name: "bench-proj" });
    await post("/api/repo-trust", {
      worktreePath,
      decision: "trusted" satisfies RepoTrustDecision,
    });

    // Persist full terminal settings slice BEFORE reloading so Zustand hydrates with valid defaults
    await fetch(`${serverOrigin}/api/stores/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...authHeaders() },
      body: JSON.stringify({
        value: JSON.stringify({
          state: {
            terminal: {
              scrollbackLines: 50000,
              notificationSequences: { osc9: true, osc99: true, osc777: true },
              activatePythonEnv: true,
              whenQuitting: "ask",
              bidiText: false,
              agentTerminals: "run",
              gpuRenderer: options.gpuRenderer,
              gpuForceWebGL2: options.forceWebGL2 ?? false,
            },
          },
          version: 0,
        }),
      }),
    });

    // Apply renderer settings before reloading so every new terminal uses the requested path.
    await page.waitForLoadState("networkidle");
    await page.reload();
    await page.waitForLoadState("domcontentloaded");
    await page.waitForTimeout(500);

    // Expose bench mode flags on window for diagnostics
    await page.evaluate(
      ({ gpuRenderer, forceWebGL2 }) => {
        const w = window as unknown as Record<string, unknown>;
        w.__LOXEL_BENCH_GPU_RENDERER__ = gpuRenderer;
        w.__LOXEL_BENCH_FORCE_WEBGL2__ = forceWebGL2 ?? false;
      },
      { gpuRenderer: options.gpuRenderer, forceWebGL2: options.forceWebGL2 },
    );

    const cdp = await page.context().newCDPSession(page);

    const verifyFrameCadence = async () => {
      return page.evaluate(async () => {
        const ts: number[] = [];
        await new Promise<void>((resolve) => {
          const t0 = performance.now();
          const tick = (now: number) => {
            ts.push(now);
            if (now - t0 >= 500) resolve();
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        });
        const fps = ts.length > 1 ? ((ts.length - 1) * 1000) / (ts.at(-1)! - ts[0]!) : 0;
        return {
          fps: Math.round(fps * 10) / 10,
          frames: ts.length,
          visibilityState: document.visibilityState,
        };
      });
    };

    const readAppMetrics = async (): Promise<ProcessMetricsSnapshot> => {
      return app.evaluate(({ app: electronApp }) => {
        const metrics = electronApp.getAppMetrics();
        let totalCpuPercent = 0;
        let gpuMemoryMb = 0;
        let rendererMemoryMb = 0;
        let browserMemoryMb = 0;
        const processes = metrics.map((m) => {
          const memMb = Math.round((m.memory.workingSetSize / 1024) * 100) / 100;
          const cpu = Math.round(m.cpu.percentCPUUsage * 100) / 100;
          totalCpuPercent += cpu;
          if (m.type === "GPU") gpuMemoryMb += memMb;
          else if (m.type === "Tab") rendererMemoryMb += memMb;
          else if (m.type === "Browser") browserMemoryMb += memMb;
          return { type: m.type, pid: m.pid, cpuPercent: cpu, memoryMb: memMb };
        });
        return {
          totalCpuPercent: Math.round(totalCpuPercent * 100) / 100,
          gpuMemoryMb: Math.round(gpuMemoryMb * 100) / 100,
          rendererMemoryMb: Math.round(rendererMemoryMb * 100) / 100,
          browserMemoryMb: Math.round(browserMemoryMb * 100) / 100,
          processes,
        };
      });
    };

    const measureRendererHeapBytes = async (): Promise<number> => {
      await cdp.send("HeapProfiler.enable");
      await cdp.send("HeapProfiler.collectGarbage");
      await Bun.sleep(50);
      await cdp.send("HeapProfiler.collectGarbage");
      const usage = (await cdp.send("Runtime.getHeapUsage")) as { usedSize: number };
      return usage.usedSize;
    };

    const close = async () => {
      try {
        await cdp.detach().catch(() => {});
      } catch {
        // ignore
      }
      try {
        await app.close();
      } catch {
        // ignore
      }
      rmSync(stateDir, { recursive: true, force: true });
      rmSync(worktreePath, { recursive: true, force: true });
    };

    return {
      app,
      page,
      cdp,
      instance: options.instance,
      serverOrigin,
      stateDir,
      worktreePath,
      consoleWarnings,
      authHeaders,
      verifyFrameCadence,
      readAppMetrics,
      measureRendererHeapBytes,
      close,
    };
  } catch (err) {
    await app.close().catch(() => {});
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(worktreePath, { recursive: true, force: true });
    throw err;
  }
}

export const PTY_EMITTER_PATH = resolve(import.meta.dirname, "pty-emitter.ts");
