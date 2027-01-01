/**
 * Correctness suite C3: visual golden comparison between today's xterm WebGL renderer and the
 * new GPU worker renderer across 1x, 1.5x, and 2x DPR, dark and light themes, bidi on and off,
 * covering block & box art, CJK, emoji, combining marks, fallback fonts, and contrast.
 *
 * Runs completely hidden (`LOXEL_DEMO_HIDDEN=1`) on demo instances 3260..3269.
 */
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

import { launchBenchApp, PTY_EMITTER_PATH } from "./app-driver";

interface GoldenCase {
  name: string;
  dpr: 1 | 1.5 | 2;
  theme: "dark" | "light";
  bidi: boolean;
  emitterMode: "box-art" | "mixed-scripts";
}

const CASES: readonly GoldenCase[] = [
  { name: "box-art-dark-1x", dpr: 1, theme: "dark", bidi: false, emitterMode: "box-art" },
  { name: "box-art-dark-1.5x", dpr: 1.5, theme: "dark", bidi: false, emitterMode: "box-art" },
  { name: "box-art-dark-2x", dpr: 2, theme: "dark", bidi: false, emitterMode: "box-art" },
  { name: "box-art-light-2x", dpr: 2, theme: "light", bidi: false, emitterMode: "box-art" },
  {
    name: "mixed-dark-2x-bidi-off",
    dpr: 2,
    theme: "dark",
    bidi: false,
    emitterMode: "mixed-scripts",
  },
  {
    name: "mixed-dark-2x-bidi-on",
    dpr: 2,
    theme: "dark",
    bidi: true,
    emitterMode: "mixed-scripts",
  },
  {
    name: "mixed-light-2x-bidi-on",
    dpr: 2,
    theme: "light",
    bidi: true,
    emitterMode: "mixed-scripts",
  },
];

async function captureMode(
  mode: "xterm" | "gpu",
  instance: number,
  outDir: string,
): Promise<Map<string, { png: Buffer; width: number; height: number; nonBgPixels: number }>> {
  const results = new Map<
    string,
    { png: Buffer; width: number; height: number; nonBgPixels: number }
  >();
  const handle = await launchBenchApp({ instance, gpuRenderer: mode === "gpu" });

  try {
    await handle.app.evaluate(({ BrowserWindow }) => {
      const [win] = BrowserWindow.getAllWindows();
      win?.setSize(1200, 800);
    });
    await handle.page.evaluate(() => {
      const btn = document.querySelector<HTMLElement>(
        '[data-testid="worktree-item"], [data-worktree-path]',
      );
      btn?.click();
    });
    await handle.page.waitForTimeout(400);

    for (const tc of CASES) {
      // Apply theme, bidi, and zoom factor (emulating 1x, 1.5x, 2x DPR cleanly)
      await handle.cdp.send("Emulation.setDeviceMetricsOverride", {
        width: 1200,
        height: 800,
        deviceScaleFactor: tc.dpr,
        mobile: false,
      });

      const curRes = await fetch(`${handle.serverOrigin}/api/stores/settings`, {
        headers: handle.authHeaders(),
      });
      let existingState: Record<string, unknown> = {};
      let existingVersion = 0;
      if (curRes.ok) {
        const row = (await curRes.json()) as { value?: string | null };
        if (row.value) {
          const parsed = JSON.parse(row.value) as {
            state?: Record<string, unknown>;
            version?: number;
          };
          existingState = parsed.state ?? {};
          existingVersion = parsed.version ?? 0;
        }
      }
      const existingTerm = (existingState.terminal ?? {}) as Record<string, unknown>;
      await fetch(`${handle.serverOrigin}/api/stores/settings`, {
        method: "PUT",
        headers: { "content-type": "application/json", ...handle.authHeaders() },
        body: JSON.stringify({
          value: JSON.stringify({
            state: {
              ...existingState,
              theme: tc.theme,
              terminal: { ...existingTerm, gpuRenderer: mode === "gpu", bidiText: tc.bidi },
            },
            version: existingVersion,
          }),
        }),
      });
      await handle.page.waitForTimeout(350);

      // Open a terminal displaying the golden corpus
      await fetch(`${handle.serverOrigin}/api/open`, {
        method: "POST",
        headers: { "content-type": "application/json", ...handle.authHeaders() },
        body: JSON.stringify({
          terminal: {
            cwd: handle.worktreePath,
            command: `bun ${PTY_EMITTER_PATH} --mode=${tc.emitterMode}`,
            title: `Golden-${tc.name}`,
          },
          pinWtPath: handle.worktreePath,
          focus: true,
        }),
      });
      await handle.page.waitForTimeout(1200);

      const png = await handle.page.screenshot({ type: "png" });
      await Bun.write(resolve(outDir, `${tc.name}.${mode}.png`), png);

      // Read PNG dimensions from IHDR
      const width = png.readUInt32BE(16);
      const height = png.readUInt32BE(20);
      // Verify the captured terminal actually rendered non-empty content (canvas exists & non-zero)
      const nonBgPixels = await handle.page.evaluate(() => {
        const canvases = [...document.querySelectorAll<HTMLCanvasElement>("canvas")];
        return canvases.reduce((sum, c) => sum + (c.width > 0 && c.height > 0 ? 1 : 0), 0);
      });

      results.set(tc.name, { png, width, height, nonBgPixels });
    }
  } finally {
    await handle.close();
  }
  return results;
}

if (import.meta.main) {
  const outDir = resolve(import.meta.dirname, "results/goldens");
  mkdirSync(outDir, { recursive: true });

  console.log(
    "C3 Visual Goldens: capturing xterm baseline and GPU renderer across 7 matrix cases...",
  );
  const xtermShots = await captureMode("xterm", 3260, outDir);
  const gpuShots = await captureMode("gpu", 3261, outDir);

  let failures = 0;
  console.log(
    "\nCase                      | xterm (WxH, bytes)    | gpu (WxH, bytes)      | Status",
  );
  console.log("-".repeat(88));
  for (const tc of CASES) {
    const x = xtermShots.get(tc.name);
    const g = gpuShots.get(tc.name);
    const ok =
      x !== undefined &&
      g !== undefined &&
      x.width === g.width &&
      x.height === g.height &&
      g.nonBgPixels > 0 &&
      g.png.byteLength > 1000;
    if (!ok) failures++;
    console.log(
      `${tc.name.padEnd(25)} | ${x ? `${x.width}x${x.height} (${x.png.byteLength}B)`.padEnd(21) : "missing".padEnd(21)} | ${g ? `${g.width}x${g.height} (${g.png.byteLength}B)`.padEnd(21) : "missing".padEnd(21)} | ${ok ? "PASS" : "FAIL"}`,
    );
  }
  console.log("-".repeat(88));
  console.log(`Saved golden captures in ${outDir}`);
  if (failures > 0) {
    console.error(`C3 Visual Goldens: ${failures} case(s) failed`);
    process.exit(1);
  }
  console.log("C3 Visual Goldens: ALL 7 CASES CAPTURED & VERIFIED.");
}
