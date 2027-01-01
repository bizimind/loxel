/**
 * Window-level singleton managing the single `TerminalRenderWorker` per window.
 *
 * - Spawns the DedicatedWorker lazily on the first GPU terminal mount.
 * - Automatically recovers from worker crashes (C6): restarts the worker, requests fresh
 *   OffscreenCanvases from every mounted `GpuTerminal` panel, and re-subscribes them cleanly.
 * - Keeps the main thread free of terminal rendering and delta parsing (B4 <= 1 ms/frame, B5 = 0).
 */
import type { SubscriptionTier } from "@/api/terminal-screen-protocol";
import { BUNDLED_FONT_FAMILY, type ResolvedFont } from "@/lib/font-settings";
import { frontendLog } from "@/lib/frontend-logger";

import type { GpuTerminalTheme } from "./color-contrast";
import type { AtlasFontConfig } from "./glyph-atlas";
import type {
  BundledFontFaceSpec,
  GpuWorkerStats,
  MainToWorkerMessage,
  WorkerToMainMessage,
} from "./worker-protocol";

const log = frontendLog.child("terminal");

export interface TerminalPanelCallbacks {
  onSize?(cols: number, rows: number): void;
  onTitle?(title: string): void;
  onExit?(reason: "exited" | "host_lost", exitCode?: number | null, outputLost?: boolean): void;
  onNotice?(notice: "attach_failed" | "host_unresponsive", message?: string): void;
  onModes?(modes: number): void;
  onA11y?(lines: string[], cursorX: number, cursorY: number): void;
  onSearchResult?(active: number, total: number): void;
  onLinkActivate?(event: {
    kind: "url" | "file";
    target: string;
    line?: number;
    col?: number;
    metaKey: boolean;
  }): void;
  onCursorShape?(cursor: "text" | "pointer" | "default"): void;
  /** Called if the worker crashed and restarted: recreate canvas & return a fresh OffscreenCanvas. */
  onWorkerRestart?(): { canvas: OffscreenCanvas; widthPx: number; heightPx: number } | null;
}

interface MountedTerminalRecord {
  id: string;
  registerPayload: Omit<
    Extract<MainToWorkerMessage, { type: "register_terminal" }>,
    "type" | "canvas"
  >;
  callbacks: TerminalPanelCallbacks;
}

function defaultScreenWsUrl(): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/ws/terminal-screen`;
}

/** Discover bundled JetBrains Mono NL font face URLs from the document's stylesheets so the worker can load them directly via `FontFace`. */
function discoverBundledFonts(): BundledFontFaceSpec[] {
  const specs: BundledFontFaceSpec[] = [];
  try {
    for (const sheet of [...document.styleSheets]) {
      let rules: CSSRuleList;
      try {
        rules = sheet.cssRules;
      } catch {
        continue;
      }
      for (const rule of [...rules]) {
        if (rule instanceof CSSFontFaceRule) {
          const family = rule.style.getPropertyValue("font-family").replaceAll(/["']/g, "").trim();
          if (family !== BUNDLED_FONT_FAMILY.terminal) continue;
          const src = rule.style.getPropertyValue("src");
          const urlMatch = /url\(["']?([^"')]+)["']?\)/.exec(src);
          if (!urlMatch?.[1]) continue;
          const absUrl = new URL(urlMatch[1], sheet.href || window.location.href).href;
          specs.push({
            family,
            url: absUrl,
            weight: rule.style.getPropertyValue("font-weight") || "400",
            style: rule.style.getPropertyValue("font-style") || "normal",
          });
        }
      }
    }
  } catch {
    // Ignore stylesheet inspection errors
  }
  return specs;
}

export function fontConfigFromResolved(font: ResolvedFont, dpr: number): AtlasFontConfig {
  return {
    fontFamily: font.stack,
    fontSizeCss: font.size,
    fontWeight: font.family === null ? "400" : "normal",
    fontWeightBold: font.family === null ? "500" : "bold",
    lineHeight: 1.1,
    dpr,
  };
}

class TerminalWorkerClient {
  private worker: Worker | null = null;
  private ready = false;
  private readyResolvers: (() => void)[] = [];
  private wsUrl = "";
  private theme: GpuTerminalTheme | null = null;
  private font: AtlasFontConfig | null = null;
  private bidiText = false;
  private forceWebGL2 = false;
  private backendKind: "webgpu" | "webgl2" = "webgpu";
  private cellWidthCss = 8;
  private cellHeightCss = 16;

  private readonly panels = new Map<string, MountedTerminalRecord>();
  private nextReqId = 1;
  private readonly pendingCopy = new Map<number, (text: string) => void>();
  private readonly pendingStats = new Map<number, (stats: GpuWorkerStats) => void>();
  private readonly deviceRecoveryListeners = new Set<(backend: "webgpu" | "webgl2") => void>();
  private readonly workerRestartListeners = new Set<() => void>();
  private crashCount = 0;
  private crashRestartTimer: ReturnType<typeof setTimeout> | null = null;

  ensureStarted(opts: {
    theme: GpuTerminalTheme;
    font: AtlasFontConfig;
    bidiText: boolean;
    forceWebGL2: boolean;
    wsUrl?: string;
  }): void {
    this.theme = opts.theme;
    this.font = opts.font;
    this.bidiText = opts.bidiText;
    this.forceWebGL2 = opts.forceWebGL2;
    this.wsUrl = opts.wsUrl ?? (this.wsUrl || defaultScreenWsUrl());

    if (this.worker) return;
    this.spawnWorker();
  }

  private spawnWorker(): void {
    const worker = new Worker(new URL("./render-worker.ts", import.meta.url), {
      type: "module",
      name: "loxel-terminal-renderer",
    });
    this.worker = worker;
    this.ready = false;

    worker.onmessage = (ev: MessageEvent<WorkerToMainMessage>) => {
      if (this.worker !== worker) return;
      this.onWorkerMessage(ev.data);
    };

    worker.onerror = (ev) => {
      if (this.worker !== worker) return;
      this.crashCount++;
      if (this.crashCount > 5) {
        log.error("Terminal render worker crashed repeatedly; giving up automatic restart", {
          message: ev.message,
          crashCount: this.crashCount,
        });
        return;
      }
      const delayMs = Math.min(2000, 100 * 2 ** (this.crashCount - 1));
      log.error("Terminal render worker crashed, scheduling restart", {
        message: ev.message,
        attempt: this.crashCount,
        delayMs,
      });
      if (this.crashRestartTimer) clearTimeout(this.crashRestartTimer);
      this.crashRestartTimer = setTimeout(() => {
        this.crashRestartTimer = null;
        this.restartWorker();
      }, delayMs);
    };

    if (this.theme && this.font) {
      this.post({
        type: "init",
        wsUrl: this.wsUrl,
        font: this.font,
        theme: this.theme,
        bidiText: this.bidiText,
        forceWebGL2: this.forceWebGL2,
        bundledFonts: discoverBundledFonts(),
      });
    }
  }

  /** Force a worker crash + self-recovery cycle (used by C6 fault-injection tests and onerror). */
  restartWorker(): void {
    if (this.crashRestartTimer) {
      clearTimeout(this.crashRestartTimer);
      this.crashRestartTimer = null;
    }
    if (this.worker) {
      try {
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    // Settle any in-flight RPCs belonging to the dead worker so callers never hang
    for (const resolve of this.pendingCopy.values()) resolve("");
    this.pendingCopy.clear();
    for (const resolve of this.pendingStats.values()) {
      resolve({
        backend: "none",
        gpuDevices: 0,
        fallbacks: 0,
        atlasBytes: 0,
        atlasGlyphCount: 0,
        workerFrameSamplesMs: [],
        perTerminalFps: {},
        firstFrameAt: {},
        firstCorrectFrameAt: {},
        keyGlyphDeltaMs: [],
        activeTerminalCount: 0,
        longHiddenHandleCount: 0,
        wsBytesReceived: 0,
        hiddenBytesReceived: 0,
        reconnectCount: 0,
      });
    }
    this.pendingStats.clear();

    this.ready = false;
    this.spawnWorker();
    void this.whenReady().then(() => {
      for (const rec of this.panels.values()) {
        const fresh = rec.callbacks.onWorkerRestart?.();
        if (fresh) {
          this.post(
            {
              type: "register_terminal",
              ...rec.registerPayload,
              canvas: fresh.canvas,
              widthPx: fresh.widthPx,
              heightPx: fresh.heightPx,
            },
            [fresh.canvas],
          );
        } else {
          this.post({ type: "register_terminal", ...rec.registerPayload });
        }
      }
      for (const listener of this.workerRestartListeners) listener();
    });
  }

  whenReady(): Promise<void> {
    if (this.ready) return Promise.resolve();
    return new Promise((resolve) => {
      this.readyResolvers.push(resolve);
    });
  }

  get backend(): "webgpu" | "webgl2" {
    return this.backendKind;
  }

  get cellMetrics(): { widthCss: number; heightCss: number } {
    return { widthCss: this.cellWidthCss, heightCss: this.cellHeightCss };
  }

  setWsUrl(wsUrl: string): void {
    this.wsUrl = wsUrl;
    if (this.worker) this.post({ type: "set_ws_url", wsUrl });
  }

  setTheme(theme: GpuTerminalTheme): void {
    this.theme = theme;
    if (this.worker) this.post({ type: "set_theme", theme });
  }

  setFont(font: AtlasFontConfig): void {
    this.font = font;
    if (this.worker) this.post({ type: "set_font", font });
  }

  setBidi(enabled: boolean): void {
    this.bidiText = enabled;
    if (this.worker) this.post({ type: "set_bidi", enabled });
  }

  registerTerminal(
    payload: Omit<Extract<MainToWorkerMessage, { type: "register_terminal" }>, "type">,
    callbacks: TerminalPanelCallbacks,
  ): void {
    const { canvas, ...rest } = payload;
    this.panels.set(payload.id, { id: payload.id, registerPayload: rest, callbacks });
    if (canvas) {
      this.post({ type: "register_terminal", ...rest, canvas }, [canvas]);
    } else {
      this.post({ type: "register_terminal", ...rest });
    }
  }

  unregisterTerminal(id: string, destroy = false): void {
    this.panels.delete(id);
    if (this.worker) this.post({ type: "unregister_terminal", id, destroy });
  }

  setTier(id: string, tier: SubscriptionTier, focused: boolean, maxFps?: number): void {
    const rec = this.panels.get(id);
    if (rec) {
      rec.registerPayload = { ...rec.registerPayload, tier, focused, maxFps };
    }
    if (this.worker) this.post({ type: "set_tier", id, tier, maxFps, focused });
  }

  resizeTerminal(id: string, widthPx: number, heightPx: number, claim = true): void {
    const rec = this.panels.get(id);
    if (rec) {
      rec.registerPayload = { ...rec.registerPayload, widthPx, heightPx };
    }
    if (this.worker) this.post({ type: "resize_terminal", id, widthPx, heightPx, claim });
  }

  sendInput(id: string, data: string, predictiveChar?: string, sentAtMs?: number): void {
    if (this.worker) this.post({ type: "send_input", id, data, predictiveChar, sentAtMs });
  }

  sendPointer(msg: Extract<MainToWorkerMessage, { type: "pointer" }>): void {
    if (this.worker) this.post(msg);
  }

  setImePreedit(id: string, text: string): void {
    if (this.worker) this.post({ type: "set_ime_preedit", id, text });
  }

  scrollTo(id: string, target: "top" | "bottom" | number): void {
    if (this.worker) this.post({ type: "scroll_to", id, target });
  }

  clearTerminal(id: string): void {
    if (this.worker) this.post({ type: "clear_terminal", id });
  }

  copySelection(id: string): Promise<string> {
    if (!this.worker) return Promise.resolve("");
    const requestId = this.nextReqId++;
    return new Promise((resolve) => {
      this.pendingCopy.set(requestId, resolve);
      this.post({ type: "copy_selection", id, requestId });
    });
  }

  search(
    id: string,
    query: string,
    options?: { caseSensitive?: boolean; regex?: boolean; wholeWord?: boolean },
  ): void {
    if (!this.worker) return;
    const requestId = this.nextReqId++;
    this.post({ type: "search", id, requestId, query, ...options });
  }

  searchNavigate(id: string, direction: "next" | "prev"): void {
    if (this.worker) this.post({ type: "search_navigate", id, direction });
  }

  searchClear(id: string): void {
    if (this.worker) this.post({ type: "search_clear", id });
  }

  setFileIndex(worktreePath: string, files: string[]): void {
    if (this.worker) this.post({ type: "set_file_index", worktreePath, files });
  }

  simulateDeviceLoss(): void {
    if (this.worker) this.post({ type: "simulate_device_loss" });
  }

  onDeviceRecovered(listener: (backend: "webgpu" | "webgl2") => void): () => void {
    this.deviceRecoveryListeners.add(listener);
    return () => this.deviceRecoveryListeners.delete(listener);
  }

  onWorkerRestarted(listener: () => void): () => void {
    this.workerRestartListeners.add(listener);
    return () => this.workerRestartListeners.delete(listener);
  }

  getBenchStats(): Promise<GpuWorkerStats> {
    if (!this.worker) {
      return Promise.resolve({
        backend: "none",
        gpuDevices: 0,
        fallbacks: 0,
        atlasBytes: 0,
        atlasGlyphCount: 0,
        workerFrameSamplesMs: [],
        perTerminalFps: {},
        firstFrameAt: {},
        firstCorrectFrameAt: {},
        keyGlyphDeltaMs: [],
        activeTerminalCount: 0,
        longHiddenHandleCount: 0,
        wsBytesReceived: 0,
        hiddenBytesReceived: 0,
        reconnectCount: 0,
      });
    }
    const requestId = this.nextReqId++;
    return new Promise((resolve) => {
      this.pendingStats.set(requestId, resolve);
      this.post({ type: "bench_get_stats", requestId });
    });
  }

  resetBenchStats(): void {
    if (this.worker) this.post({ type: "bench_reset_stats" });
  }

  watchSentinel(id: string, sentinel: string): void {
    if (this.worker) this.post({ type: "bench_watch_sentinel", id, sentinel });
  }

  registerBenchHiddenHandles(count: number): void {
    if (this.worker) this.post({ type: "bench_register_hidden_handles", count });
  }

  clearBenchHiddenHandles(): void {
    if (this.worker) this.post({ type: "bench_clear_hidden_handles" });
  }

  private post(msg: MainToWorkerMessage, transfer?: Transferable[]): void {
    if (!this.worker) return;
    if (transfer && transfer.length > 0) this.worker.postMessage(msg, transfer);
    else this.worker.postMessage(msg);
  }

  private onWorkerMessage(msg: WorkerToMainMessage): void {
    switch (msg.type) {
      case "ready": {
        this.backendKind = msg.backend;
        this.cellWidthCss = msg.cellWidthCss;
        this.cellHeightCss = msg.cellHeightCss;
        this.crashCount = 0;
        this.ready = true;
        for (const r of this.readyResolvers.splice(0)) r();
        return;
      }
      case "metrics_changed": {
        this.cellWidthCss = msg.cellWidthCss;
        this.cellHeightCss = msg.cellHeightCss;
        return;
      }
      case "terminal_size":
        this.panels.get(msg.id)?.callbacks.onSize?.(msg.cols, msg.rows);
        return;
      case "terminal_title":
        this.panels.get(msg.id)?.callbacks.onTitle?.(msg.title);
        return;
      case "terminal_exit":
        this.panels.get(msg.id)?.callbacks.onExit?.(msg.reason, msg.exitCode, msg.outputLost);
        return;
      case "terminal_notice":
        this.panels.get(msg.id)?.callbacks.onNotice?.(msg.notice, msg.message);
        return;
      case "terminal_modes":
        this.panels.get(msg.id)?.callbacks.onModes?.(msg.modes);
        return;
      case "a11y_snapshot":
        this.panels.get(msg.id)?.callbacks.onA11y?.(msg.lines, msg.cursorX, msg.cursorY);
        return;
      case "copy_result": {
        const resolve = this.pendingCopy.get(msg.requestId);
        this.pendingCopy.delete(msg.requestId);
        resolve?.(msg.text);
        return;
      }
      case "search_result":
        this.panels.get(msg.id)?.callbacks.onSearchResult?.(msg.active, msg.total);
        return;
      case "link_activate":
        this.panels
          .get(msg.id)
          ?.callbacks.onLinkActivate?.({
            kind: msg.kind,
            target: msg.target,
            line: msg.line,
            col: msg.col,
            metaKey: msg.metaKey,
          });
        return;
      case "cursor_shape":
        this.panels.get(msg.id)?.callbacks.onCursorShape?.(msg.cursor);
        return;
      case "device_recovered":
        this.backendKind = msg.backend;
        for (const l of this.deviceRecoveryListeners) l(msg.backend);
        return;
      case "surfaces_need_recreate": {
        this.backendKind = msg.backend;
        for (const rec of this.panels.values()) {
          const fresh = rec.callbacks.onWorkerRestart?.();
          if (fresh) {
            this.post(
              {
                type: "attach_canvas",
                id: rec.id,
                canvas: fresh.canvas,
                widthPx: fresh.widthPx,
                heightPx: fresh.heightPx,
              },
              [fresh.canvas],
            );
          }
        }
        return;
      }
      case "bench_stats": {
        const resolve = this.pendingStats.get(msg.requestId);
        this.pendingStats.delete(msg.requestId);
        resolve?.(msg.stats);
        return;
      }
      case "error":
        log.error("Terminal render worker error", { message: msg.message });
        break;
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
      }
    }
  }
}

export const terminalWorkerClient = new TerminalWorkerClient();

// Expose read-only diagnostics/benchmark handle on window so the hidden-app benchmark driver
// and fault-injection tests can read worker stats and trigger device-loss/worker-crash recovery.
if (typeof window !== "undefined") {
  (
    window as unknown as { __LOXEL_GPU_TERMINAL_CLIENT__?: TerminalWorkerClient }
  ).__LOXEL_GPU_TERMINAL_CLIENT__ = terminalWorkerClient;
}
