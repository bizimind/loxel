/**
 * The hidden demo app the benchmark drives: started without Playwright, so that Chromium schedules
 * its frames as it would a window on screen, and reached over the DevTools protocol.
 */
import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";

import type { Subprocess } from "bun";
import type * as Electron from "electron";

import { demoEnv, demoServerAnswers, demoStateDir, LOXEL_ROOT, MAIN_JS } from "../demo/demo-app";
import { Cdp, CdpTarget } from "./cdp";

const ELECTRON = resolve(
  LOXEL_ROOT,
  "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron",
);

/** The demo instances set aside for the benchmark: their ports and state are its own. */
export const BENCH_INSTANCES = { first: 3000, last: 3099 };

export interface LaunchOptions {
  instance: number;
  /** Extra Chromium switches. */
  switches?: readonly string[];
  env?: Record<string, string>;
  /** Start from the state an earlier run left instead of from nothing. */
  keepState?: boolean;
}

export interface BenchApp {
  instance: number;
  cdp: Cdp;
  process: Subprocess;
  /** The app's windows, the first one first. */
  windows(): Promise<CdpTarget[]>;
  /** The window that is not one of `known`, once there is one. */
  newWindow(known: ReadonlySet<CdpTarget>): Promise<CdpTarget>;
  /** The app's main process: `require` works in what it evaluates. */
  main: MainProcess;
  close(): Promise<void>;
}

/** Evaluates code in the Electron main process, over its Node inspector. */
export class MainProcess {
  constructor(private readonly cdp: Cdp) {}

  /** Run `fn(electron, ...args)` in the main process and return its (awaited) JSON result. */
  async evaluate<A extends readonly unknown[], R>(
    fn: (electron: typeof Electron, ...args: A) => R | Promise<R>,
    ...args: A
  ): Promise<R> {
    const reply = await this.cdp.send("Runtime.evaluate", {
      expression: `(${fn.toString()})(process.getBuiltinModule("module").createRequire(process.cwd() + "/")("electron"), ...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (reply.exceptionDetails) {
      throw new Error(`In the main process: ${JSON.stringify(reply.exceptionDetails)}`);
    }
    return (reply.result as { value?: unknown } | undefined)?.value as R;
  }

  close(): void {
    this.cdp.close();
  }
}

interface TargetInfo {
  targetId: string;
  type: string;
  url: string;
}

function assertBenchInstance(instance: number): void {
  if (instance < BENCH_INSTANCES.first || instance > BENCH_INSTANCES.last) {
    throw new Error(`Demo instance ${instance} is not one of the benchmark's`);
  }
}

/** Remove everything a benchmark instance left on disk. */
export function clearInstanceState(instance: number): void {
  assertBenchInstance(instance);
  rmSync(demoStateDir(instance), { recursive: true, force: true });
}

export async function launchBenchApp(options: LaunchOptions): Promise<BenchApp> {
  const { instance, switches = [], env = {}, keepState = false } = options;
  assertBenchInstance(instance);
  if (!existsSync(ELECTRON)) {
    throw new Error("Electron is not installed: run node node_modules/electron/install.js");
  }
  if (!existsSync(MAIN_JS)) throw new Error("Build the app first: ELECTRON=1 vite build");
  if (await demoServerAnswers(instance)) {
    throw new Error(`Something already runs on demo instance ${instance}`);
  }
  if (!keepState) clearInstanceState(instance);
  const child = Bun.spawn(
    [
      ELECTRON,
      MAIN_JS,
      "--remote-debugging-port=0",
      "--inspect=0",
      "--disable-backgrounding-occluded-windows",
      ...switches,
    ],
    {
      cwd: LOXEL_ROOT,
      env: { ...demoEnv(instance, true), ...env },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const closeChild = async () => {
    child.kill("SIGTERM");
    const exited = await Promise.race([child.exited.then(() => true), Bun.sleep(15_000)]);
    if (!exited) child.kill("SIGKILL");
    await child.exited;
    // The app's server finishes on its own a moment later.
    for (let i = 0; i < 100 && (await demoServerAnswers(instance)); i++) await Bun.sleep(100);
  };
  try {
    const urls = await debuggerUrls(child.stderr);
    const cdp = await Cdp.connect(urls.browser);
    const main = new MainProcess(await Cdp.connect(urls.main));
    const attached = new Map<string, CdpTarget>();
    const windows = async () => {
      const { targetInfos } = (await cdp.send("Target.getTargets")) as {
        targetInfos: TargetInfo[];
      };
      const pages = targetInfos.filter((t) => t.type === "page" && !t.url.startsWith("devtools:"));
      for (const { targetId } of pages) {
        if (attached.has(targetId)) continue;
        const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
        attached.set(targetId, new CdpTarget(cdp, String(sessionId)));
      }
      return pages.flatMap(({ targetId }) => attached.get(targetId) ?? []);
    };
    return {
      instance,
      cdp,
      process: child,
      windows,
      newWindow: async (known) => {
        const deadline = performance.now() + 20_000;
        for (;;) {
          const opened = (await windows()).find((window) => !known.has(window));
          if (opened) return opened;
          if (performance.now() > deadline) throw new Error("No other window opened");
          await Bun.sleep(100);
        }
      },
      main,
      close: async () => {
        main.close();
        cdp.close();
        await closeChild();
      },
    };
  } catch (error) {
    await closeChild();
    throw error;
  }
}

/** The endpoints Chromium and Node print on stderr, which is then drained. */
async function debuggerUrls(
  stderr: ReadableStream<Uint8Array>,
): Promise<{ browser: string; main: string }> {
  const reader = stderr.getReader();
  const decoder = new TextDecoder();
  let seen = "";
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += decoder.decode(value, { stream: true });
    const browser = /DevTools listening on (ws:\S+)/.exec(seen)?.[1];
    const main = /Debugger listening on (ws:\S+)/.exec(seen)?.[1];
    if (!browser || !main) continue;
    void (async () => {
      while (!(await reader.read()).done) {
        // Drained so the app never blocks on a full pipe.
      }
    })();
    return { browser, main };
  }
  throw new Error(`The app did not start:\n${seen.slice(-2000)}`);
}
