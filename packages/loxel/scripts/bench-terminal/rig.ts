/**
 * One benchmark run's setup: a hidden demo app with its own state, a made-up project in a temporary
 * folder, and the replaying terminal host its terminals run in.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";

import { DEFAULT_NOTIFICATION_SEQUENCES } from "../../src/api/ws-protocol";
import { sessionAuthorization } from "../../src/session-client";
import { demoServer, demoServerAnswers, demoStateDir } from "../demo/demo-app";
import { type BenchApp, clearInstanceState, launchBenchApp } from "./app";
import { BenchHost } from "./bench-host-api";
import { CdpTarget } from "./cdp";
import { LatencyProxy } from "./latency-proxy";
import type { PageProbe } from "./page-probe";
import { IS_SABOTAGED, sabotagePage, sabotageWorker } from "./sabotage";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe;

/** Which terminal renderer the app runs with: today's xterm.js, or the host-streamed screens. */
export type TerminalPath = "xterm" | "screens";

export interface RigOptions {
  path: TerminalPath;
  instance: number;
  /** The window's size in points. */
  window?: { width: number; height: number };
  /** The page's zoom: below 1, more cells fit. */
  zoom?: number;
  switches?: readonly string[];
  /** Put a latency proxy between the windows and the server. */
  remote?: boolean;
  /** How the app looks; dark by default. */
  theme?: "dark" | "light";
  bidiText?: boolean;
  /** Lines of history each terminal keeps; more than Loxel's default unless given. */
  scrollbackLines?: number;
  /** Device pixels to a CSS pixel; the display's own by default. */
  scale?: number;
}

const openTerminal = (worktreePath: string) => ({
  terminal: { cwd: worktreePath },
  pinWtPath: worktreePath,
  focus: true,
});

const DEFAULT_WINDOW = { width: 1920, height: 1200 };

/** This process's time on the clock the probes report on. */
export const clockNow = () => performance.timeOrigin + performance.now();

/** A probe as a script to evaluate in the page or the worker. */
async function bundleProbe(file: string): Promise<string> {
  const { outputs } = await Bun.build({
    entrypoints: [join(import.meta.dirname, file)],
    target: "browser",
    format: "iife",
  });
  return outputs[0]!.text();
}
const pageProbeSource = bundleProbe("page-probe.ts");
const workerProbeSource = bundleProbe("worker-probe.ts");

export class Rig {
  private constructor(
    readonly options: RigOptions,
    readonly app: BenchApp,
    readonly host: BenchHost,
    readonly page: CdpTarget,
    readonly worktreePath: string,
    /** The distance to the server, for a rig started with one. */
    readonly link: LatencyProxy | null,
  ) {}

  static async start(options: RigOptions): Promise<Rig> {
    const { instance, path } = options;
    // Before anything of another run is touched.
    if (await demoServerAnswers(instance)) {
      throw new Error(`Something already runs on demo instance ${instance}`);
    }
    clearInstanceState(instance);
    const worktreePath = realpathSync(mkdtempSync(join(tmpdir(), "loxel-bench-")));
    const host = await BenchHost.start(demoStateDir(instance));
    const link = options.remote ? await LatencyProxy.start() : null;
    const switches = [
      ...(options.switches ?? []),
      ...(link?.chromiumSwitches ?? []),
      // Emulating a scale would not do: a canvas's device pixels are measured at the real one.
      ...(options.scale ? [`--force-device-scale-factor=${options.scale}`] : []),
    ];
    let app: BenchApp | undefined;
    try {
      writeFileSync(join(worktreePath, "README.md"), "# Bench\n");
      await $`git init -q -b main && git add -A && git -c user.name=Bench -c user.email=bench@example.test commit -qm Start`
        .cwd(worktreePath)
        .quiet();
      app = await launchBenchApp({ instance, keepState: true, switches });
      const page = await preparedPage(app);
      const rig = new Rig(options, app, host, page, worktreePath, link);
      await rig.post("/api/projects", { path: worktreePath, name: "bench" });
      await rig.post("/api/repo-trust", { worktreePath, decision: "trusted" });
      await rig.putSettings(path);
      if (path === "screens") await rig.followWorkers();
      await rig.load();
      await rig.openFirst();
      if (path === "screens") await rig.workerStarted.promise;
      return rig;
    } catch (error) {
      await app?.close();
      await host.stop();
      link?.stop();
      rmSync(worktreePath, { recursive: true, force: true });
      throw error;
    }
  }

  /** Load the page, at the size and zoom asked for. */
  private async load(): Promise<void> {
    const { window = DEFAULT_WINDOW, zoom = 1 } = this.options;
    await this.app.main.evaluate(
      ({ BrowserWindow }, size, factor) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.setContentSize(size.width, size.height);
          win.webContents.setZoomFactor(factor);
        }
      },
      window,
      zoom,
    );
    await this.page.send("Page.reload");
    await this.page.waitFor(
      (height) => document.readyState === "complete" && innerHeight >= height - 2,
      [Math.floor(window.height / zoom)],
      { what: "the window at its size" },
    );
  }

  /** Quit the app and start it again, with the layout and the terminal host it had. */
  async relaunch(): Promise<Rig> {
    const { options, host, worktreePath, link } = this;
    await this.app.main.evaluate(({ Menu }) => {
      const items = Menu.getApplicationMenu()!.items.flatMap((item) => item.submenu?.items ?? []);
      const quit = items.find(({ label }) => label === "Quit and Keep Terminals");
      if (!quit) throw new Error(`No such menu item among ${items.map((item) => item.label)}`);
      setTimeout(() => quit.click(), 50);
    });
    await Promise.race([this.app.process.exited, Bun.sleep(4000)]);
    await this.app.close();
    const app = await launchBenchApp({
      instance: options.instance,
      keepState: true,
      switches: options.switches ?? [],
    });
    const rig = new Rig(options, app, host, await preparedPage(app), worktreePath, link);
    if (options.path === "screens") await rig.followWorkers();
    try {
      // As it is: another load would be another window's, and not start from the last one's layout.
      await rig.page.waitFor(() => document.querySelector("#root")?.childElementCount, [], {
        what: "the page",
      });
      await rig.page.evaluateSource(await pageProbeSource);
      await rig.untilOpened({
        filePath: join(worktreePath, "README.md"),
        pinWtPath: worktreePath,
        focus: true,
      });
      await rig.page.waitFor(() => benchProbe.terminalIds().length, [], {
        what: "the terminals to be restored",
      });
      if (options.path === "screens") await rig.workerStarted.promise;
    } catch (error) {
      const text = await rig.page.evaluate(() => document.body.innerText).catch(() => "");
      await rig.stop();
      throw new Error(`The app did not come back with its terminals: ${text.slice(0, 500)}`, {
        cause: error,
      });
    }
    return rig;
  }

  async post(path: string, body: object, method = "POST"): Promise<unknown> {
    const { instance } = this.options;
    const response = await fetch(`${demoServer(instance)}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...sessionAuthorization(demoStateDir(instance)),
      },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`${method} ${path} failed (${response.status}): ${text}`);
    return text ? JSON.parse(text) : null;
  }

  /** Change the settings as another window does. */
  async putSettings(path: TerminalPath, others: object = {}): Promise<void> {
    const state = {
      ...others,
      terminal: {
        scrollbackLines: this.options.scrollbackLines ?? 50_000,
        activatePythonEnv: false,
        notificationSequences: DEFAULT_NOTIFICATION_SEQUENCES,
        fastRendering: path === "screens",
        bidiText: this.options.bidiText ?? false,
      },
      theme: this.options.theme ?? "dark",
      resourceHistory: false,
      autoCheckForUpdates: false,
    };
    await this.post(
      "/api/stores/settings",
      { value: JSON.stringify({ state, version: 18 }) },
      "PUT",
    );
  }

  /** Add a worktree to the project and show it, with a terminal of its own. */
  async addWorktree(name = "second"): Promise<string> {
    // Where Loxel lists a project's worktrees from.
    const path = join(this.worktreePath, ".worktrees", name);
    await $`git worktree add -q -b ${name} ${path}`.cwd(this.worktreePath).quiet();
    await this.showWorktree(path);
    return path;
  }

  /** Show `worktreePath`, opening another terminal in it as `loxel terminal` does. */
  async showWorktree(worktreePath: string): Promise<void> {
    await this.post("/api/open", openTerminal(worktreePath));
  }

  /** Turn the wheel over a terminal; positive scrolls down. */
  async wheel(id: string, deltaY: number): Promise<void> {
    const { x, y } = await this.page.evaluate((terminal) => benchProbe.centerOf(terminal), id);
    await this.page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY,
    });
  }

  /** Open something as the CLI does, once a window has connected. */
  private async untilOpened(body: object): Promise<void> {
    const deadline = performance.now() + 20_000;
    for (;;) {
      try {
        await this.post("/api/open", body);
        return;
      } catch (error) {
        if (performance.now() > deadline) throw error;
        await Bun.sleep(200);
      }
    }
  }

  /** The first terminal, opened as the CLI does, which also shows its worktree. */
  private async openFirst(): Promise<void> {
    await this.untilOpened(openTerminal(this.worktreePath));
    await this.page.waitFor(() => benchProbe.terminalIds().length, [], {
      what: "the first terminal",
    });
  }

  terminalIds(): Promise<string[]> {
    return this.page.evaluate(() => benchProbe.terminalIds());
  }

  /**
   * Open terminals beside the ones there, and wait until their sessions run; or the same panels with
   * no terminal in them (`isEmpty`), to compare with.
   */
  async open(
    count: number,
    options: { columns?: number; focus?: boolean; worktreePath?: string; isEmpty?: boolean } = {},
  ): Promise<string[]> {
    const ids = Array.from({ length: count }, () => crypto.randomUUID());
    await this.page.evaluate((panels, open) => benchProbe.open(panels, open), ids, {
      worktreePath: this.worktreePath,
      ...options,
    });
    if (!options.isEmpty) await this.host.waitFor(ids);
    return ids;
  }

  /**
   * Run `action` and return its result with when terminal `id` first drew a screen holding `text`,
   * having watched from before the action. Times are on {@link clockNow}'s clock.
   */
  async untilShown<T>(
    id: string,
    text: string,
    action: () => Promise<T>,
    timeoutMs = 10_000,
  ): Promise<{ result: T; shownAt: number }> {
    const target = this.drawing;
    const token = crypto.randomUUID();
    await target.evaluate(
      (key, terminal, wanted, limit) => benchProbe.arm(key, terminal, wanted, limit),
      token,
      id,
      text,
      timeoutMs,
    );
    const result = await action();
    return { result, shownAt: await target.evaluate((key) => benchProbe.armed(key), token) };
  }

  private worker: CdpTarget | null = null;
  private readonly workerStarted = Promise.withResolvers<void>();

  /** Where terminals are drawn, and so watched: the page, or the renderer's worker. */
  get drawing(): CdpTarget {
    if (this.options.path === "xterm") return this.page;
    if (!this.worker) throw new Error("The terminal renderer's worker is not running");
    return this.worker;
  }

  /** Follow the page's workers: the terminal renderer's gets the probe. */
  private async followWorkers(): Promise<void> {
    const source = await workerProbeSource;
    this.page.on("Target.attachedToTarget", ({ sessionId, targetInfo }) => {
      const { title, url } = targetInfo as { title: string; url: string };
      if (!url.includes("renderer-worker") && title !== "terminal-renderer") return;
      const worker = new CdpTarget(this.page.cdp, String(sessionId));
      const isRunning = () => "terminalRenderer" in globalThis;
      void worker
        .waitFor(isRunning, [], { what: "the terminal renderer to start" })
        .then(() => (IS_SABOTAGED ? worker.evaluate(sabotageWorker) : undefined))
        .then(() => worker.evaluateSource(source))
        .then(() => {
          this.worker = worker;
          this.workerStarted.resolve();
        }, this.workerStarted.reject);
    });
    await this.page.send("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true,
    });
  }

  /** Record when each of `ids` draws. */
  watchDraws(ids: readonly string[]): Promise<void> {
    return this.drawing.evaluate((terminals) => benchProbe.watchDraws(terminals), [...ids]);
  }

  /** The draws recorded since the last call. */
  takeDraws(): Promise<Record<string, number[]>> {
    return this.drawing.evaluate(() => benchProbe.takeDraws());
  }

  /**
   * The physical memory the window's process needs: after a garbage collection, and once Chromium's
   * allocators gave back what they kept for later, as they do when the system runs short.
   */
  async windowMemory(): Promise<number> {
    for (const target of new Set([this.page, this.drawing])) {
      for (let pass = 0; pass < 3; pass++) await target.send("HeapProfiler.collectGarbage");
    }
    await this.page.send("Memory.simulatePressureNotification", { level: "critical" });
    await Bun.sleep(1500);
    const pid = await this.app.main.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.webContents.getOSProcessId(),
    );
    const report = await $`footprint -p ${pid} -f bytes`.quiet().text();
    const bytes = /phys_footprint: (\d+)/.exec(report)?.[1];
    if (!bytes) throw new Error(`Could not read the window's memory: ${report.slice(0, 500)}`);
    return Number(bytes);
  }

  /** What the page's and the worker's heaps hold, JavaScript's and the DOM's, after a collection. */
  async heap(): Promise<number> {
    let bytes = 0;
    for (const target of new Set([this.page, this.drawing])) {
      for (let pass = 0; pass < 3; pass++) await target.send("HeapProfiler.collectGarbage");
      const usage = (await target.send("Runtime.getHeapUsage")) as {
        usedSize: number;
        embedderHeapUsedSize?: number;
        backingStorageSize?: number;
      };
      bytes += usage.usedSize + (usage.embedderHeapUsedSize ?? 0) + (usage.backingStorageSize ?? 0);
    }
    return bytes;
  }

  /** What the render worker did since the last call; null for xterm.js. */
  async rendererStats(): Promise<ReturnType<WorkerProbe["takeStats"]> | null> {
    if (this.options.path === "xterm") return null;
    return this.drawing.evaluateSource("benchProbe.takeStats()") as Promise<
      ReturnType<WorkerProbe["takeStats"]>
    >;
  }

  /** Bytes about terminals `ids` that reach the window, page and worker, while `action` runs. */
  async terminalBytes(ids: ReadonlySet<string>, action: () => Promise<unknown>): Promise<number> {
    let bytes = 0;
    await this.rendererStats();
    await this.page.send("Network.enable");
    const stop = this.page.on("Network.webSocketFrameReceived", ({ response }) => {
      const { opcode, payloadData } = response as { opcode: number; payloadData: string };
      if (opcode === 2) {
        const frame = Buffer.from(payloadData, "base64");
        if (ids.has(frame.toString("latin1", 1, 37))) bytes += frame.byteLength;
      } else if ([...ids].some((id) => payloadData.includes(id))) bytes += payloadData.length;
    });
    await action();
    stop();
    await this.page.send("Network.disable");
    const { bytesByTerminal = {} } = (await this.rendererStats()) ?? {};
    for (const [id, count] of Object.entries(bytesByTerminal)) if (ids.has(id)) bytes += count;
    return bytes;
  }

  /** What the app's processes and the host use over `ms`: CPU as a share of one core. */
  async costs(ms: number): Promise<Record<string, { cpuPercent: number; memoryMb: number }>> {
    const read = () =>
      this.app.main.evaluate(({ app }) =>
        app
          .getAppMetrics()
          .map(({ type, cpu, memory }) => ({
            type,
            cpu: cpu.cumulativeCPUUsage ?? 0,
            memoryMb: memory.workingSetSize / 1024,
          })),
      );
    const [before, hostBefore] = [await read(), await this.host.stats()];
    await Bun.sleep(ms);
    const [after, hostAfter] = [await read(), await this.host.stats()];
    const costs = after.map(({ type, cpu, memoryMb }) => {
      const cpuBefore = before.find((metric) => metric.type === type)?.cpu ?? 0;
      return [type, { cpuPercent: ((cpu - cpuBefore) * 100_000) / ms, memoryMb }] as const;
    });
    const host = {
      cpuPercent: ((hostAfter.cpuMs - hostBefore.cpuMs) * 100) / ms,
      memoryMb: hostAfter.rssBytes / 1024 / 1024,
    };
    return { ...Object.fromEntries(costs), Host: host };
  }

  /** Click-free focus: the terminal takes the keyboard as when its panel is picked. */
  focus(id: string): Promise<void> {
    return this.page.evaluate((terminal) => benchProbe.focus(terminal), id);
  }

  /** Press a character key as the user would. */
  async press(key: string): Promise<void> {
    const code = `Key${key.toUpperCase()}`;
    const windowsVirtualKeyCode = key.toUpperCase().charCodeAt(0);
    await this.page.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key,
      code,
      text: key,
      windowsVirtualKeyCode,
    });
    await this.page.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key,
      code,
      windowsVirtualKeyCode,
    });
  }

  /** A picture of terminal `id`'s panel, in device pixels. */
  async capture(id: string): Promise<string> {
    const clip = await this.page.evaluate((terminal) => benchProbe.textAreaOf(terminal), id);
    const { data } = await this.page.send("Page.captureScreenshot", {
      format: "png",
      clip: { ...clip, scale: 1 },
    });
    return String(data);
  }

  /** Another window of the app, on the same worktree and terminals. */
  async secondWindow(): Promise<Rig> {
    const known = new Set(await this.app.windows());
    await this.app.main.evaluate(({ app }) => void app.emit("new-window-for-tab"));
    const page = await this.app.newWindow(known);
    await page.send("Page.enable");
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: await pageProbeSource });
    const rig = new Rig(this.options, this.app, this.host, page, this.worktreePath, this.link);
    if (this.options.path === "screens") await rig.followWorkers();
    await page.send("Page.reload");
    await page.waitFor(() => document.readyState === "complete", [], { what: "a second window" });
    // What is opened from outside goes to the window used last.
    await page.waitFor(() => "benchProbe" in globalThis, [], { what: "the page's probe" });
    await Bun.sleep(1000);
    await page.evaluate(() => void window.dispatchEvent(new Event("focus")));
    await Bun.sleep(300);
    await rig.openFirst();
    if (this.options.path === "screens") await rig.workerStarted.promise;
    return rig;
  }

  /** The process that serves the windows. */
  async serverPid(): Promise<number> {
    const port = new URL(demoServer(this.options.instance)).port;
    const pids = await $`lsof -nP -iTCP:${port} -sTCP:LISTEN -t`.quiet().text();
    return Number(pids.trim().split("\n")[0]);
  }

  async stop(): Promise<void> {
    await this.app.close();
    await this.host.stop();
    this.link?.stop();
    rmSync(this.worktreePath, { recursive: true, force: true });
    clearInstanceState(this.options.instance);
  }
}

/** The app's window, with the probe in every page it loads from now on. */
async function preparedPage(app: BenchApp): Promise<CdpTarget> {
  const page = await firstWindow(app);
  await page.send("Page.enable");
  // The hidden window never has the system's focus.
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: await pageProbeSource });
  if (IS_SABOTAGED) {
    const source = `(${sabotagePage.toString()})()`;
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source });
  }
  return page;
}

async function firstWindow(app: BenchApp): Promise<CdpTarget> {
  const deadline = performance.now() + 30_000;
  while (performance.now() < deadline) {
    const [window] = await app.windows();
    if (window) return window;
    await Bun.sleep(100);
  }
  throw new Error("The app opened no window");
}
