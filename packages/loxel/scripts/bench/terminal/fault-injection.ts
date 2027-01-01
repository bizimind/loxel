/**
 * Correctness suite C6: Fault injection in the real hidden Electron app.
 *
 * Tests automatic self-recovery for:
 * 1. WebGPU `device.destroy()` (device loss)
 * 2. WebGL2 `WEBGL_lose_context.loseContext()` (context loss)
 * 3. Render worker crash (`terminate()` + restart + canvas re-transfer + resubscribe)
 * 4. Output flood (10,000 lines burst)
 */
import type { GpuWorkerStats } from "../../../src/components/terminal/gpu";
import { launchBenchApp, PTY_EMITTER_PATH } from "./app-driver";

async function runFaultSuite(forceWebGL2: boolean, instance: number): Promise<void> {
  const label = forceWebGL2 ? "WebGL2" : "WebGPU";
  const handle = await launchBenchApp({ instance, gpuRenderer: true, forceWebGL2 });

  try {
    await handle.page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>(
        '[data-testid="worktree-item"], [data-worktree-path]',
      );
      btn?.click();
    });
    await handle.page.waitForTimeout(400);

    // Open a live terminal panel so the GPU worker starts
    const termId = crypto.randomUUID();
    await handle.page.evaluate(
      ({ id }) => {
        window.dispatchEvent(
          new CustomEvent("loxel-create-terminal", {
            detail: { terminalId: id, title: "Fault-Test", focus: true },
          }),
        );
      },
      { id: termId },
    );
    await handle.page.waitForTimeout(800);

    // 1. Trigger GPU device / WebGL2 context loss and verify automatic recovery
    const recoveredBackend = await handle.page.evaluate(async () => {
      const client = (
        window as unknown as {
          __LOXEL_GPU_TERMINAL_CLIENT__?: {
            whenReady(): Promise<void>;
            simulateDeviceLoss(): void;
            onDeviceRecovered(fn: (b: "webgpu" | "webgl2") => void): () => void;
          };
        }
      ).__LOXEL_GPU_TERMINAL_CLIENT__;
      if (!client) throw new Error("GPU worker client missing");
      await client.whenReady();
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Device recovery timed out")), 5000);
        const unsub = client.onDeviceRecovered((backend) => {
          clearTimeout(timer);
          unsub();
          resolve(backend);
        });
        client.simulateDeviceLoss();
      });
    });
    console.log(
      `[C6 ${label}] GPU device/context loss recovered cleanly -> backend=${recoveredBackend}`,
    );

    // 2. Trigger worker crash + automatic restart + re-subscribe
    const afterCrash = await handle.page.evaluate(async (id) => {
      const client = (
        window as unknown as {
          __LOXEL_GPU_TERMINAL_CLIENT__?: {
            restartWorker(): void;
            onWorkerRestarted(fn: () => void): () => void;
            watchSentinel(id: string, sentinel: string): void;
            sendInput(id: string, data: string): void;
            getBenchStats(): Promise<GpuWorkerStats>;
          };
        }
      ).__LOXEL_GPU_TERMINAL_CLIENT__;
      if (!client) throw new Error("GPU worker client missing");

      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Worker restart timed out")), 5000);
        const unsub = client.onWorkerRestarted(() => {
          clearTimeout(timer);
          unsub();
          resolve();
        });
        client.restartWorker();
      });

      // Verify typing into the recovered terminal renders the expected sentinel!
      const sentinel = "AFTER_CRASH_OK";
      client.watchSentinel(id, sentinel);
      client.sendInput(id, `echo ${sentinel}\r`);
      const deadline = performance.now() + 4000;
      while (performance.now() < deadline) {
        const st = await client.getBenchStats();
        if (st.firstCorrectFrameAt[id] !== undefined) return { ok: true, backend: st.backend };
        await new Promise<void>((r) => {
          setTimeout(r, 30);
        });
      }
      return { ok: false, backend: "none" };
    }, termId);

    if (!afterCrash.ok)
      throw new Error(`[C6 ${label}] Terminal failed to recover after worker crash`);
    console.log(
      `[C6 ${label}] Worker crash recovered & rendered sentinel -> backend=${afterCrash.backend}`,
    );

    // 3. Output flood (10,000 lines) -> verify terminal renders final sentinel without diverging
    if (!forceWebGL2) {
      const floodOk = await handle.page.evaluate(
        async ({ id, emitterPath }) => {
          const client = (
            window as unknown as {
              __LOXEL_GPU_TERMINAL_CLIENT__?: {
                watchSentinel(id: string, sentinel: string): void;
                sendInput(id: string, data: string): void;
                getBenchStats(): Promise<GpuWorkerStats>;
              };
            }
          ).__LOXEL_GPU_TERMINAL_CLIENT__;
          if (!client) return false;
          const sentinel = "C6_FLOOD_10K_DONE";
          client.watchSentinel(id, sentinel);
          client.sendInput(
            id,
            `bun ${emitterPath} --mode=flood --lines=10000 --sentinel=${sentinel}\r`,
          );
          const deadline = performance.now() + 8000;
          while (performance.now() < deadline) {
            const st = await client.getBenchStats();
            if (st.firstCorrectFrameAt[id] !== undefined) return true;
            await new Promise<void>((r) => {
              setTimeout(r, 30);
            });
          }
          return false;
        },
        { id: termId, emitterPath: PTY_EMITTER_PATH },
      );
      if (!floodOk) throw new Error("[C6] Output flood did not converge to final sentinel");
      console.log("[C6] 10,000-line output flood recovered cleanly to final sentinel");
    }
  } finally {
    await handle.close();
  }
}

if (import.meta.main) {
  await runFaultSuite(false, 3270);
  await runFaultSuite(true, 3271);
  console.log("C6 FAULT INJECTION SUITE: ALL CHECKS PASSED.");
}
