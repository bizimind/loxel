/**
 * Dedicated per-window terminal render worker.
 *
 * Owns:
 * - One dedicated WebSocket to `/ws/terminal-screen` (so screen deltas never touch the main thread)
 * - One shared GPU backend per window: WebGPU (`1 GPUDevice`) or WebGL2 shared-context fallback
 *   (`1 WebGL2RenderingContext` + `transferToImageBitmap`)
 * - One shared 2048x2048 RGBA8 glyph atlas (`16 MB <= 64 MB`)
 * - All active terminals' `ScreenGridState` grids, LRU scrollback page caches, selection, links,
 *   search match highlights, IME preedit, and mouse-mode reporting
 * - Single worker-side `requestAnimationFrame` render loop
 */
import {
  BIN_MSG_SCREEN_FRAME,
  MODE_ALT_SCREEN,
  MODE_MOUSE_ANY,
  MODE_MOUSE_DRAG,
  MODE_MOUSE_SGR,
  MODE_MOUSE_VT200,
  MODE_MOUSE_X10,
  type ScreenGridState,
  type ScreenRow,
  type SerializedScrollbackPage,
  type StyleTable,
  type SubscriptionTier,
  type TerminalSearchMatch,
  type TerminalSearchResult,
  applyScreenFrame,
  createScreenGrid,
  decodeScreenFrame,
  decodeScrollbackRows,
} from "@/api/terminal-screen-protocol";
import { encodeInputFrame } from "@/api/terminal-stream";

import {
  type HoveredLinkRange,
  type SearchHighlight,
  type SelectionRange,
  buildCellInstances,
} from "./cell-instance-builder";
import { type ResolvedPalette, buildResolvedPalette } from "./color-contrast";
import { GlyphAtlas } from "./glyph-atlas";
import { createWebGl2Backend } from "./webgl2-backend";
import { type GpuBackend, createWebGpuBackend } from "./webgpu-backend";
import type {
  BundledFontFaceSpec,
  GpuWorkerStats,
  MainToWorkerMessage,
  WorkerToMainMessage,
} from "./worker-protocol";

const SCROLLBACK_PAGE_SIZE = 100;
const MAX_CACHED_SCROLLBACK_PAGES = 20;
const MAX_FRAME_SAMPLES = 300;
const MAX_KEY_LATENCY_SAMPLES = 120;
const A11Y_THROTTLE_MS = 100;
const CURSOR_BLINK_MS = 530;

const textEncoder = new TextEncoder();

/** Absolute monotonic wall-referenced ms shared identically between Main Thread and Worker. */
function epochNow(): number {
  return performance.timeOrigin + performance.now();
}

interface CachedScrollbackPage {
  startLine: number;
  styles: StyleTable;
  rows: ScreenRow[];
  lastUsed: number;
}

interface PendingKeyProbe {
  sentAtMs: number;
  expectedChar: string;
}

interface TerminalEntry {
  id: string;
  tier: SubscriptionTier;
  maxFps?: number;
  focused: boolean;
  cwd?: string;
  worktreePath?: string;
  scrollbackLines?: number;
  activatePythonEnv?: boolean;
  windowId?: string;
  canvas: OffscreenCanvas | null;
  widthPx: number;
  heightPx: number;
  cols: number;
  rows: number;
  /** Last (cols, rows) sent to the host via `screen_subscribe` or `screen_resize`. */
  lastSentCols: number;
  lastSentRows: number;
  /** Null while `long_hidden` so renderer memory per hidden session stays tiny (B3 <= 50 KB). */
  grid: ScreenGridState | null;
  dirty: boolean;
  viewportOffsetLines: number;
  scrollbackPages: Map<number, CachedScrollbackPage>;
  inFlightPages: Set<number>;
  selection: SelectionRange | null;
  selecting: boolean;
  selectionAnchor: { line: number; col: number } | null;
  hoveredLink: HoveredLinkRange | null;
  searchMatches: TerminalSearchMatch[];
  activeSearchIndex: number;
  imePreedit: string;
  lastModes: number;
  lastTitle: string;
  /** Presentation telemetry */
  frameTimes: number[];
  drops: number;
  totalFramesPresented: number;
  lastPresentedAt: number;
  lastA11yAt: number;
  lastA11yText: string;
  /** Optional sentinel string watched by B1 benchmark for exact first-correct-frame detection. */
  watchedSentinel: string | null;
  pendingKeyProbe: PendingKeyProbe | null;
  /** Render the next incoming host frame immediately (tab switch / input / resize confirmation). */
  immediateRenderPending: boolean;
  /** Predictive local echo overlay (E11) cleared on next host frame. */
  predictiveEcho: { x: number; y: number; chars: string } | null;
}

function post(msg: WorkerToMainMessage): void {
  self.postMessage(msg);
}

class TerminalRenderWorker {
  private backend: GpuBackend | null = null;
  private atlas: GlyphAtlas | null = null;
  private palette: ResolvedPalette | null = null;
  private bidiText = false;
  private forceWebGL2 = false;
  private wsUrl = "";
  private ws: WebSocket | null = null;
  private wsConnected = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;
  private reconnectCount = 0;

  private readonly terminals = new Map<string, TerminalEntry>();
  private readonly fileIndexes = new Map<
    string,
    { paths: Set<string>; basenames: Map<string, string> }
  >();
  private readonly longHiddenBenchHandles: { id: string; tier: SubscriptionTier }[] = [];
  private readonly pendingInputs: { id: string; bytes: Uint8Array }[] = [];

  private nextServerReqId = 1;
  private readonly pendingScrollback = new Map<number, { terminalId: string; pageIndex: number }>();
  private readonly pendingSearch = new Map<
    number,
    { terminalId: string; clientRequestId: number }
  >();

  private instanceScratch: Uint32Array = new Uint32Array(8192 * 8);
  private rafScheduled = false;
  private cursorBlinkOn = true;
  private lastBlinkToggleAt = performance.now();
  private blinkTimer: ReturnType<typeof setInterval> | null = null;

  // Diagnostics / benchmark stats
  private fallbacks = 0;
  private workerFrameSamplesMs: number[] = [];
  private firstFrameAt: Record<string, number> = {};
  private firstCorrectFrameAt: Record<string, number> = {};
  private keyGlyphDeltaMs: number[] = [];
  private wsBytesReceived = 0;
  private hiddenBytesReceived = 0;
  private estimatedRttMs = 0;
  private lastInputSentAt = 0;
  private recovering = false;

  async handleMessage(msg: MainToWorkerMessage): Promise<void> {
    switch (msg.type) {
      case "init": {
        this.wsUrl = msg.wsUrl;
        this.bidiText = msg.bidiText;
        this.forceWebGL2 = msg.forceWebGL2;
        this.palette = buildResolvedPalette(msg.theme);
        await this.loadBundledFonts(msg.bundledFonts);
        this.atlas = new GlyphAtlas(msg.font);
        await this.initBackend();
        this.connectWebSocket();
        this.startBlinkTimer();
        post({
          type: "ready",
          backend: this.backend?.kind ?? "webgl2",
          cellWidthCss: this.atlas.metrics.cellWidthCss,
          cellHeightCss: this.atlas.metrics.cellHeightCss,
        });
        return;
      }
      case "set_ws_url": {
        if (msg.wsUrl === this.wsUrl) return;
        this.wsUrl = msg.wsUrl;
        this.reconnectAttempt = 0;
        try {
          this.ws?.close();
        } catch {
          // ignore
        }
        this.connectWebSocket();
        return;
      }
      case "set_theme": {
        this.palette = buildResolvedPalette(msg.theme);
        this.markAllVisibleDirty();
        return;
      }
      case "set_font": {
        if (!this.atlas) return;
        const changed = this.atlas.updateConfig(msg.font);
        if (changed) {
          post({
            type: "metrics_changed",
            cellWidthCss: this.atlas.metrics.cellWidthCss,
            cellHeightCss: this.atlas.metrics.cellHeightCss,
          });
          // Recompute cols/rows for every active terminal (claim PTY size for any non-hidden terminal,
          // since font changes usually happen from Settings while the terminal textarea is blurred)
          for (const t of this.terminals.values()) {
            this.updateTerminalDimensions(t, t.widthPx, t.heightPx, t.tier !== "long_hidden");
          }
          this.markAllVisibleDirty();
        }
        return;
      }
      case "set_bidi": {
        if (this.bidiText === msg.enabled) return;
        this.bidiText = msg.enabled;
        this.markAllVisibleDirty();
        return;
      }
      case "register_terminal": {
        const { cols, rows } = this.computeColsRows(msg.widthPx, msg.heightPx);
        const entry: TerminalEntry = {
          id: msg.id,
          tier: msg.tier,
          maxFps: msg.maxFps,
          focused: msg.focused,
          cwd: msg.cwd,
          worktreePath: msg.worktreePath,
          scrollbackLines: msg.scrollbackLines,
          activatePythonEnv: msg.activatePythonEnv,
          windowId: msg.windowId,
          canvas: msg.canvas ?? null,
          widthPx: msg.widthPx,
          heightPx: msg.heightPx,
          cols,
          rows,
          lastSentCols: cols,
          lastSentRows: rows,
          grid: msg.tier === "long_hidden" ? null : createScreenGrid(cols, rows),
          dirty: msg.tier !== "long_hidden",
          viewportOffsetLines: 0,
          scrollbackPages: new Map(),
          inFlightPages: new Set(),
          selection: null,
          selecting: false,
          selectionAnchor: null,
          hoveredLink: null,
          searchMatches: [],
          activeSearchIndex: -1,
          imePreedit: "",
          lastModes: 0,
          lastTitle: "",
          frameTimes: [],
          drops: 0,
          totalFramesPresented: 0,
          lastPresentedAt: 0,
          lastA11yAt: 0,
          lastA11yText: "",
          watchedSentinel: null,
          pendingKeyProbe: null,
          immediateRenderPending: msg.tier !== "long_hidden",
          predictiveEcho: null,
        };
        this.terminals.set(msg.id, entry);
        if (entry.canvas && this.backend) {
          this.backend.registerSurface(entry.id, entry.canvas, entry.widthPx, entry.heightPx);
        }
        this.sendSubscribe(entry);
        if (entry.dirty) this.scheduleRender();
        return;
      }
      case "attach_canvas": {
        const t = this.terminals.get(msg.id);
        if (!t) return;
        t.canvas = msg.canvas;
        t.widthPx = msg.widthPx;
        t.heightPx = msg.heightPx;
        if (this.backend) {
          this.backend.registerSurface(t.id, t.canvas, t.widthPx, t.heightPx);
        }
        t.dirty = true;
        this.scheduleRender();
        return;
      }
      case "unregister_terminal": {
        const t = this.terminals.get(msg.id);
        if (!t) return;
        this.backend?.unregisterSurface(t.id);
        this.terminals.delete(msg.id);
        delete this.firstFrameAt[msg.id];
        delete this.firstCorrectFrameAt[msg.id];
        for (const [reqId, p] of this.pendingScrollback) {
          if (p.terminalId === msg.id) this.pendingScrollback.delete(reqId);
        }
        for (const [reqId, p] of this.pendingSearch) {
          if (p.terminalId === msg.id) this.pendingSearch.delete(reqId);
        }
        if (msg.destroy) {
          this.sendJson({ type: "screen_destroy", id: msg.id });
        } else {
          this.sendJson({ type: "screen_detach", id: msg.id });
        }
        return;
      }
      case "set_tier": {
        const t = this.terminals.get(msg.id);
        if (!t) return;
        const prevTier = t.tier;
        t.tier = msg.tier;
        t.maxFps = msg.maxFps;
        t.focused = msg.focused;

        if (msg.tier === "long_hidden") {
          // Drop screen buffer & scrollback pages immediately so hidden memory stays <= 50 KB (B3)
          t.grid = null;
          t.scrollbackPages.clear();
          t.inFlightPages.clear();
          t.selection = null;
          t.searchMatches = [];
          t.dirty = false;
        } else if (!t.grid) {
          t.grid = createScreenGrid(t.cols, t.rows);
          t.dirty = false;
          t.immediateRenderPending = true;
        } else if (prevTier === "long_hidden") {
          t.immediateRenderPending = true;
        }

        if (prevTier !== msg.tier || msg.tier === "focused") {
          this.sendJson({
            type: "screen_tier",
            id: t.id,
            tier: t.tier,
            ...(t.maxFps === undefined ? {} : { maxFps: t.maxFps }),
          });
        }
        // Only schedule an immediate blank draw if already visible (e.g. focus border change);
        // when waking from long_hidden, wait for the host's screen snapshot so we don't waste a draw.
        if (t.grid && prevTier !== "long_hidden") {
          t.dirty = true;
          this.scheduleRender();
        }
        return;
      }
      case "resize_terminal": {
        const t = this.terminals.get(msg.id);
        if (!t) return;
        this.updateTerminalDimensions(t, msg.widthPx, msg.heightPx, msg.claim);
        return;
      }
      case "send_input": {
        const t = this.terminals.get(msg.id);
        if (t) {
          t.immediateRenderPending = true;
          // Typing snaps viewport back to live bottom
          if (t.viewportOffsetLines > 0) {
            t.viewportOffsetLines = 0;
            t.dirty = true;
          }
          this.lastInputSentAt = performance.now();
          if (msg.sentAtMs !== undefined && msg.predictiveChar) {
            t.pendingKeyProbe = { sentAtMs: msg.sentAtMs, expectedChar: msg.predictiveChar };
          }
          // E11: Predictive local echo when link latency > 30ms and not in alt screen
          if (
            this.estimatedRttMs > 30 &&
            msg.predictiveChar &&
            t.grid &&
            (t.grid.modes & MODE_ALT_SCREEN) === 0 &&
            msg.predictiveChar.length === 1 &&
            msg.predictiveChar.charCodeAt(0) >= 0x20 &&
            msg.predictiveChar.charCodeAt(0) <= 0x7e
          ) {
            const cur = t.predictiveEcho;
            if (cur && cur.y === t.grid.cursorY) {
              cur.chars += msg.predictiveChar;
            } else {
              t.predictiveEcho = {
                x: t.grid.cursorX,
                y: t.grid.cursorY,
                chars: msg.predictiveChar,
              };
            }
            t.dirty = true;
            this.scheduleRender();
          }
        }
        const bytes = textEncoder.encode(msg.data);
        this.sendBinaryInput(msg.id, bytes);
        return;
      }
      case "pointer": {
        this.handlePointer(msg);
        return;
      }
      case "set_ime_preedit": {
        const t = this.terminals.get(msg.id);
        if (!t) return;
        t.imePreedit = msg.text;
        t.dirty = true;
        this.scheduleRender();
        return;
      }
      case "scroll_to": {
        const t = this.terminals.get(msg.id);
        if (!t?.grid) return;
        if (msg.target === "top") t.viewportOffsetLines = t.grid.scrollbackLength;
        else if (msg.target === "bottom") t.viewportOffsetLines = 0;
        else {
          t.viewportOffsetLines = Math.max(0, Math.min(t.grid.scrollbackLength, msg.target));
        }
        this.prefetchScrollbackAroundViewport(t);
        t.dirty = true;
        this.scheduleRender();
        return;
      }
      case "clear_terminal": {
        const t = this.terminals.get(msg.id);
        if (!t) return;
        t.viewportOffsetLines = 0;
        t.selection = null;
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          // Send form-feed / clear screen sequence to shell
          this.sendBinaryInput(msg.id, textEncoder.encode("\x0c"));
        }
        return;
      }
      case "copy_selection": {
        const t = this.terminals.get(msg.id);
        const text = t ? this.extractSelectionText(t) : "";
        post({ type: "copy_result", requestId: msg.requestId, text });
        return;
      }
      case "search": {
        const t = this.terminals.get(msg.id);
        if (!t) {
          post({
            type: "search_result",
            id: msg.id,
            requestId: msg.requestId,
            active: 0,
            total: 0,
          });
          return;
        }
        if (!msg.query) {
          t.searchMatches = [];
          t.activeSearchIndex = -1;
          t.dirty = true;
          this.scheduleRender();
          post({
            type: "search_result",
            id: msg.id,
            requestId: msg.requestId,
            active: 0,
            total: 0,
          });
          return;
        }
        const serverReqId = this.nextServerReqId++;
        this.pendingSearch.set(serverReqId, { terminalId: msg.id, clientRequestId: msg.requestId });
        this.sendJson({
          type: "screen_search",
          requestId: serverReqId,
          id: msg.id,
          query: msg.query,
          caseSensitive: msg.caseSensitive,
          regex: msg.regex,
          wholeWord: msg.wholeWord,
        });
        return;
      }
      case "search_navigate": {
        const t = this.terminals.get(msg.id);
        if (!t || t.searchMatches.length === 0) return;
        const n = t.searchMatches.length;
        if (msg.direction === "next") {
          t.activeSearchIndex = (t.activeSearchIndex + 1) % n;
        } else {
          t.activeSearchIndex = (t.activeSearchIndex - 1 + n) % n;
        }
        this.scrollToSearchMatch(t);
        post({
          type: "search_result",
          id: t.id,
          requestId: 0,
          active: t.activeSearchIndex + 1,
          total: n,
        });
        t.dirty = true;
        this.scheduleRender();
        return;
      }
      case "search_clear": {
        const t = this.terminals.get(msg.id);
        if (!t) return;
        t.searchMatches = [];
        t.activeSearchIndex = -1;
        t.dirty = true;
        this.scheduleRender();
        return;
      }
      case "set_file_index": {
        const paths = new Set(msg.files);
        const basenames = new Map<string, string>();
        for (const p of msg.files) {
          const base = p.split("/").at(-1) ?? p;
          if (!basenames.has(base)) basenames.set(base, p);
        }
        this.fileIndexes.set(msg.worktreePath, { paths, basenames });
        return;
      }
      case "simulate_device_loss": {
        this.backend?.simulateDeviceLoss();
        return;
      }
      case "bench_get_stats": {
        post({ type: "bench_stats", requestId: msg.requestId, stats: this.collectStats() });
        return;
      }
      case "bench_reset_stats": {
        this.workerFrameSamplesMs = [];
        this.keyGlyphDeltaMs = [];
        this.wsBytesReceived = 0;
        this.hiddenBytesReceived = 0;
        for (const t of this.terminals.values()) {
          t.frameTimes = [];
          t.drops = 0;
          t.totalFramesPresented = 0;
        }
        return;
      }
      case "bench_watch_sentinel": {
        delete this.firstCorrectFrameAt[msg.id];
        const t = this.terminals.get(msg.id);
        if (t) t.watchedSentinel = msg.sentinel;
        return;
      }
      case "bench_register_hidden_handles": {
        this.longHiddenBenchHandles.length = 0;
        for (let i = 0; i < msg.count; i++) {
          this.longHiddenBenchHandles.push({
            id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
            tier: "long_hidden",
          });
        }
        return;
      }
      case "bench_clear_hidden_handles": {
        this.longHiddenBenchHandles.length = 0;
        break;
      }
      default: {
        const _exhaustive: never = msg;
        void _exhaustive;
      }
    }
  }

  private async loadBundledFonts(specs: readonly BundledFontFaceSpec[]): Promise<void> {
    if (typeof FontFace === "undefined") return;
    const workerFonts = (self as unknown as { fonts?: FontFaceSet }).fonts;
    if (!workerFonts) return;
    await Promise.allSettled(
      specs.map(async (s) => {
        try {
          const face = new FontFace(s.family, `url(${s.url})`, {
            weight: s.weight,
            style: s.style,
          });
          await face.load();
          workerFonts.add(face);
        } catch {
          // Fallback to system monospace if font URL unavailable in test environment
        }
      }),
    );
  }

  private async initBackend(): Promise<GpuBackend | null> {
    const onLost = () => {
      void this.recoverFromDeviceLoss();
    };
    if (!this.forceWebGL2) {
      try {
        const gpu = await createWebGpuBackend(onLost);
        if (gpu) {
          this.backend = gpu;
          return gpu;
        }
      } catch {
        // Fall through to WebGL2 shared-context backend
      }
    }
    const gl = createWebGl2Backend(onLost);
    if (!gl) {
      this.fallbacks++;
      post({ type: "error", message: "Neither WebGPU nor WebGL2 is available in render worker" });
      return null;
    }
    this.backend = gl;
    return gl;
  }

  private async recoverFromDeviceLoss(): Promise<void> {
    if (this.recovering) return;
    this.recovering = true;
    try {
      const prevKind = this.backend?.kind ?? null;
      this.backend?.dispose();
      this.backend = null;
      const restored = await this.initBackend();
      if (!restored) return;
      this.atlas?.reset();
      const switchedBackend = prevKind !== null && prevKind !== restored.kind;
      if (switchedBackend) {
        // An OffscreenCanvas bound to WebGPU cannot be rebound to bitmaprenderer (WebGL2); ask
        // the main thread to create and transfer fresh panel canvases.
        post({ type: "surfaces_need_recreate", backend: restored.kind });
      }
      for (const t of this.terminals.values()) {
        if (!switchedBackend && t.canvas) {
          restored.registerSurface(t.id, t.canvas, t.widthPx, t.heightPx);
        }
        if (t.tier !== "long_hidden") {
          this.sendJson({ type: "screen_resync", id: t.id });
          t.dirty = true;
        }
      }
      this.scheduleRender();
      post({ type: "device_recovered", backend: restored.kind });
    } finally {
      this.recovering = false;
    }
  }

  private connectWebSocket(): void {
    if (!this.wsUrl) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const ws = new WebSocket(this.wsUrl);
    ws.binaryType = "arraybuffer";
    this.ws = ws;

    ws.addEventListener("open", () => {
      if (this.ws !== ws) return;
      const wasReconnect = this.reconnectAttempt > 0;
      this.wsConnected = true;
      this.reconnectAttempt = 0;
      if (wasReconnect) this.reconnectCount++;
      for (const t of this.terminals.values()) {
        this.sendSubscribe(t);
      }
      if (this.pendingInputs.length > 0) {
        const queued = this.pendingInputs.splice(0, this.pendingInputs.length);
        for (const item of queued) {
          const frame = encodeInputFrame(item.id, item.bytes);
          ws.send(frame);
        }
      }
    });

    ws.addEventListener("message", (ev) => {
      if (this.ws !== ws) return;
      if (typeof ev.data === "string") {
        this.wsBytesReceived += ev.data.length;
        this.onServerJson(ev.data);
      } else if (ev.data instanceof ArrayBuffer) {
        this.wsBytesReceived += ev.data.byteLength;
        this.onServerBinary(new Uint8Array(ev.data));
      }
    });

    ws.addEventListener("close", () => {
      if (this.ws !== ws) return;
      this.wsConnected = false;
      // Clear in-flight scrollback/search requests so reconnects never stall on dropped RPCs
      for (const t of this.terminals.values()) t.inFlightPages.clear();
      this.pendingScrollback.clear();
      for (const pending of this.pendingSearch.values()) {
        post({
          type: "search_result",
          id: pending.terminalId,
          requestId: pending.clientRequestId,
          active: 0,
          total: 0,
        });
      }
      this.pendingSearch.clear();
      this.scheduleReconnect();
    });

    ws.addEventListener("error", () => {
      // close event handles reconnect
    });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    const delay =
      this.reconnectAttempt === 0
        ? 10
        : Math.min(2000, 100 * 2 ** Math.min(5, this.reconnectAttempt));
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connectWebSocket();
    }, delay);
  }

  private sendJson(obj: object): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(JSON.stringify(obj));
  }

  private sendBinaryInput(terminalId: string, payload: Uint8Array): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      if (this.pendingInputs.length < 64) {
        this.pendingInputs.push({ id: terminalId, bytes: payload });
      }
      return;
    }
    const frame = encodeInputFrame(terminalId, payload);
    this.ws.send(frame);
  }

  private sendSubscribe(t: TerminalEntry): void {
    if (!this.wsConnected) return;
    t.lastSentCols = t.cols;
    t.lastSentRows = t.rows;
    this.sendJson({
      type: "screen_subscribe",
      id: t.id,
      tier: t.tier,
      ...(t.maxFps === undefined ? {} : { maxFps: t.maxFps }),
      cols: t.cols,
      rows: t.rows,
      ...(t.cwd ? { cwd: t.cwd } : {}),
      ...(t.worktreePath ? { worktreePath: t.worktreePath } : {}),
      ...(t.scrollbackLines !== undefined ? { scrollbackLines: t.scrollbackLines } : {}),
      ...(t.activatePythonEnv !== undefined ? { activatePythonEnv: t.activatePythonEnv } : {}),
      ...(t.windowId ? { windowId: t.windowId } : {}),
    });
  }

  private onServerBinary(bytes: Uint8Array): void {
    if (bytes.byteLength < 37 || bytes[0] !== BIN_MSG_SCREEN_FRAME) return;
    let frame: ReturnType<typeof decodeScreenFrame>;
    try {
      frame = decodeScreenFrame(bytes);
    } catch {
      return;
    }
    const t = this.terminals.get(frame.terminalId);
    if (!t) return;

    if (t.tier === "long_hidden") {
      this.hiddenBytesReceived += bytes.byteLength;
      return;
    }

    if (!t.grid) {
      t.grid = createScreenGrid(frame.cols, frame.rows);
    }

    const prevScrollbackVersion = t.grid.scrollbackVersion;
    const applied = applyScreenFrame(t.grid, frame);
    if (!applied.applied || applied.checksumMismatch) {
      this.sendJson({ type: "screen_resync", id: t.id });
      return;
    }
    if (t.grid.scrollbackVersion !== prevScrollbackVersion) {
      t.scrollbackPages.clear();
      t.inFlightPages.clear();
      if (t.viewportOffsetLines > 0) {
        this.prefetchScrollbackAroundViewport(t);
      }
    }

    // Reconcile any predictive local echo against authoritative host screen
    t.predictiveEcho = null;

    // Estimate link RTT when a frame arrives shortly after input
    if (this.lastInputSentAt > 0) {
      const sample = performance.now() - this.lastInputSentAt;
      if (sample > 0 && sample < 1000) {
        this.estimatedRttMs =
          this.estimatedRttMs === 0 ? sample : this.estimatedRttMs * 0.7 + sample * 0.3;
      }
      this.lastInputSentAt = 0;
    }

    // Acknowledge immediately so host state-sync unblocks the next coalesced delta
    this.sendJson({ type: "screen_ack", id: t.id, rev: frame.rev });

    if (t.grid.modes !== t.lastModes) {
      t.lastModes = t.grid.modes;
      post({ type: "terminal_modes", id: t.id, modes: t.grid.modes });
    }
    if (t.grid.title !== t.lastTitle) {
      t.lastTitle = t.grid.title;
      post({ type: "terminal_title", id: t.id, title: t.grid.title });
    }

    // Keep scroll offset clamped to new scrollback length
    if (t.viewportOffsetLines > t.grid.scrollbackLength) {
      t.viewportOffsetLines = t.grid.scrollbackLength;
    }

    t.dirty = true;
    const renderFocusedNow =
      t.immediateRenderPending ||
      (t.focused && this.backend?.kind === "webgl2" && performance.now() - t.lastPresentedAt >= 12);
    if (renderFocusedNow && t.canvas && this.backend && this.atlas && this.palette) {
      t.immediateRenderPending = false;
      const start = performance.now();
      if (this.renderSingleTerminal(t)) {
        const frameMs = performance.now() - start;
        this.workerFrameSamplesMs.push(frameMs);
        if (this.workerFrameSamplesMs.length > MAX_FRAME_SAMPLES) {
          this.workerFrameSamplesMs.shift();
        }
      }
    } else {
      this.scheduleRender();
    }
  }

  private onServerJson(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null || !("type" in parsed)) return;
    const msg = parsed as Record<string, unknown>;

    switch (msg.type) {
      case "screen_scrollback_result": {
        const reqId = typeof msg.requestId === "number" ? msg.requestId : 0;
        const pending = this.pendingScrollback.get(reqId);
        this.pendingScrollback.delete(reqId);
        if (!pending) return;
        const t = this.terminals.get(pending.terminalId);
        if (!t) return;
        t.inFlightPages.delete(pending.pageIndex);
        if (typeof msg.page !== "object" || msg.page === null) return;
        const pageObj = msg.page as Partial<SerializedScrollbackPage>;
        if (
          typeof pageObj.rowsBase64 !== "string" ||
          typeof pageObj.cols !== "number" ||
          typeof pageObj.startLine !== "number"
        ) {
          return;
        }
        try {
          const rawBytes = Uint8Array.from(atob(pageObj.rowsBase64), (c) => c.charCodeAt(0));
          const decoded = decodeScrollbackRows(rawBytes, pageObj.cols);
          // Do not cache empty pages (race with scrollback trim) or stale-width pages
          if (
            decoded.rows.length === 0 ||
            (t.grid && pageObj.cols !== t.grid.cols) ||
            (t.grid &&
              typeof pageObj.totalScrollbackLines === "number" &&
              pageObj.startLine >= pageObj.totalScrollbackLines)
          ) {
            return;
          }
          t.scrollbackPages.set(pending.pageIndex, {
            startLine: pageObj.startLine,
            styles: decoded.styles,
            rows: decoded.rows,
            lastUsed: performance.now(),
          });
          this.evictScrollbackCache(t);
          t.dirty = true;
          this.scheduleRender();
        } catch {
          // Ignore malformed scrollback payload
        }
        return;
      }
      case "screen_search_result": {
        const reqId = typeof msg.requestId === "number" ? msg.requestId : 0;
        const pending = this.pendingSearch.get(reqId);
        this.pendingSearch.delete(reqId);
        if (!pending) return;
        const t = this.terminals.get(pending.terminalId);
        const resultObj =
          typeof msg.result === "object" && msg.result !== null
            ? (msg.result as Partial<TerminalSearchResult>)
            : null;
        if (!t || !resultObj || !Array.isArray(resultObj.matches)) {
          post({
            type: "search_result",
            id: pending.terminalId,
            requestId: pending.clientRequestId,
            active: 0,
            total: 0,
          });
          return;
        }
        t.searchMatches = resultObj.matches;
        t.activeSearchIndex = resultObj.matches.length > 0 ? resultObj.matches.length - 1 : -1;
        this.scrollToSearchMatch(t);
        t.dirty = true;
        this.scheduleRender();
        post({
          type: "search_result",
          id: t.id,
          requestId: pending.clientRequestId,
          active: t.activeSearchIndex + 1,
          total: resultObj.matches.length,
        });
        return;
      }
      case "terminal_exit": {
        const id = typeof msg.id === "string" ? msg.id : "";
        post({
          type: "terminal_exit",
          id,
          reason: msg.reason === "host_lost" ? "host_lost" : "exited",
          exitCode: typeof msg.exitCode === "number" ? msg.exitCode : null,
          outputLost: msg.outputLost === true,
        });
        return;
      }
      case "terminal_notice": {
        const id = typeof msg.id === "string" ? msg.id : "";
        post({
          type: "terminal_notice",
          id,
          notice: msg.notice === "host_unresponsive" ? "host_unresponsive" : "attach_failed",
          message: typeof msg.message === "string" ? msg.message : undefined,
        });
        break;
      }
      default:
        break;
    }
  }

  private computeColsRows(widthPx: number, heightPx: number): { cols: number; rows: number } {
    // Hidden/unlaid-out mounts report 0x0; default to 80x24 rather than spawning a 2x1 PTY.
    if (widthPx <= 0 || heightPx <= 0) return { cols: 80, rows: 24 };
    const cw = this.atlas?.metrics.cellWidthPx ?? 14;
    const ch = this.atlas?.metrics.cellHeightPx ?? 28;
    const cols = Math.max(2, Math.min(1000, Math.floor(widthPx / cw)));
    const rows = Math.max(1, Math.min(500, Math.floor(heightPx / ch)));
    return { cols, rows };
  }

  private updateTerminalDimensions(
    t: TerminalEntry,
    widthPx: number,
    heightPx: number,
    claim: boolean,
  ): void {
    if (widthPx <= 0 || heightPx <= 0) return;
    const nextW = Math.max(1, Math.round(widthPx));
    const nextH = Math.max(1, Math.round(heightPx));
    const surfaceChanged = nextW !== t.widthPx || nextH !== t.heightPx;
    if (surfaceChanged) {
      t.widthPx = nextW;
      t.heightPx = nextH;
      this.backend?.resizeSurface(t.id, t.widthPx, t.heightPx);
    }
    const { cols, rows } = this.computeColsRows(t.widthPx, t.heightPx);
    if (cols !== t.cols || rows !== t.rows) {
      if (cols !== t.cols) {
        // Width change reflows scrollback lines; invalidate cached pages
        t.scrollbackPages.clear();
        t.inFlightPages.clear();
      }
      t.cols = cols;
      t.rows = rows;
      post({ type: "terminal_size", id: t.id, cols, rows });
    }
    if (claim && (cols !== t.lastSentCols || rows !== t.lastSentRows)) {
      t.lastSentCols = cols;
      t.lastSentRows = rows;
      t.immediateRenderPending = true;
      this.sendJson({ type: "screen_resize", id: t.id, cols, rows });
    }
    if (!surfaceChanged) return;
    t.dirty = true;
    // Redraw immediately at exact 1:1 cell proportions into the new surface size so dragging
    // shows crisp text + background filler / clean clipping with zero stretching or flashing.
    if (t.canvas && this.backend && this.atlas && this.palette && t.tier !== "long_hidden") {
      const start = performance.now();
      if (this.renderSingleTerminal(t)) {
        const frameMs = performance.now() - start;
        this.workerFrameSamplesMs.push(frameMs);
        if (this.workerFrameSamplesMs.length > MAX_FRAME_SAMPLES) {
          this.workerFrameSamplesMs.shift();
        }
        return;
      }
    }
    this.scheduleRender();
  }

  private markAllVisibleDirty(): void {
    for (const t of this.terminals.values()) {
      if (t.grid && t.tier !== "long_hidden") t.dirty = true;
    }
    this.scheduleRender();
  }

  private startBlinkTimer(): void {
    if (this.blinkTimer) clearInterval(this.blinkTimer);
    this.blinkTimer = setInterval(() => {
      this.cursorBlinkOn = !this.cursorBlinkOn;
      this.lastBlinkToggleAt = performance.now();
      for (const t of this.terminals.values()) {
        if (t.focused && t.grid && t.grid.cursorVisible && t.grid.cursorBlink) {
          t.dirty = true;
          this.scheduleRender();
        }
      }
    }, CURSOR_BLINK_MS);
  }

  private scheduleRender(): void {
    if (this.rafScheduled) return;
    this.rafScheduled = true;
    requestAnimationFrame(() => {
      this.rafScheduled = false;
      this.renderFrame();
    });
  }

  private renderSingleTerminal(t: TerminalEntry): boolean {
    if (!this.backend || !this.atlas || !this.palette) return false;
    if (!t.dirty || !t.grid || !t.canvas || t.tier === "long_hidden") return false;
    t.dirty = false;

    const grid = t.grid;
    const searchHighlights: SearchHighlight[] = [];
    if (t.searchMatches.length > 0) {
      const viewTop = Math.max(0, grid.scrollbackLength - t.viewportOffsetLines);
      const viewBot = viewTop + grid.rows;
      for (let i = 0; i < t.searchMatches.length; i++) {
        const m = t.searchMatches[i]!;
        if (m.line >= viewTop && m.line < viewBot) {
          searchHighlights.push({
            line: m.line,
            col: m.col,
            length: m.length,
            active: i === t.activeSearchIndex,
          });
        }
      }
    }

    const built = buildCellInstances({
      grid,
      palette: this.palette,
      atlas: this.atlas,
      viewportOffsetLines: t.viewportOffsetLines,
      getScrollbackRow: (absLine) => this.lookupScrollbackRow(t, absLine),
      bidiText: this.bidiText,
      focused: t.focused,
      cursorBlinkOn: this.cursorBlinkOn,
      selection: t.selection,
      searchHighlights,
      hoveredLink: t.hoveredLink,
      imePreedit: t.imePreedit,
      predictiveEcho: t.imePreedit ? null : t.predictiveEcho,
      outBuffer: this.instanceScratch,
    });
    this.instanceScratch = built.buffer;

    this.backend.syncAtlas(this.atlas);
    this.backend.renderTerminal(
      t.id,
      this.palette.bgRgba,
      this.atlas.metrics.cellWidthPx,
      this.atlas.metrics.cellHeightPx,
      this.atlas.metrics.dpr,
      built.buffer,
      built.instanceCount,
    );

    const presentedAt = performance.now();
    const presentedEpoch = epochNow();
    this.recordPresentation(t, presentedAt, presentedEpoch);
    this.maybeEmitA11y(t, presentedAt);
    return true;
  }

  private renderFrame(): void {
    if (!this.backend || !this.atlas || !this.palette) return;
    const frameStart = performance.now();
    let renderedAny = false;

    // 1. Always render focused terminals first so focused 60fps never queues behind unfocused blits
    for (const t of this.terminals.values()) {
      if (t.focused && this.renderSingleTerminal(t)) {
        renderedAny = true;
      }
    }

    // 2. Render dirty unfocused terminals; on WebGL2 cap blits per rAF tick so transferToImageBitmap
    //    never triggers GPU-process backpressure on the focused terminal's 60fps stream.
    const maxUnfocusedPerTick = this.backend.kind === "webgl2" ? 8 : Number.POSITIVE_INFINITY;
    let unfocusedRendered = 0;
    let hasRemainingDirty = false;
    for (const t of this.terminals.values()) {
      if (t.focused || !t.dirty || !t.grid || !t.canvas || t.tier === "long_hidden") continue;
      if (unfocusedRendered >= maxUnfocusedPerTick) {
        hasRemainingDirty = true;
        break;
      }
      if (this.renderSingleTerminal(t)) {
        renderedAny = true;
        unfocusedRendered++;
      }
    }

    if (renderedAny) {
      const frameMs = performance.now() - frameStart;
      this.workerFrameSamplesMs.push(frameMs);
      if (this.workerFrameSamplesMs.length > MAX_FRAME_SAMPLES) {
        this.workerFrameSamplesMs.shift();
      }
    }

    if (hasRemainingDirty) {
      this.scheduleRender();
    }
  }

  private recordPresentation(t: TerminalEntry, presentedAt: number, presentedEpoch: number): void {
    if (this.firstFrameAt[t.id] === undefined && t.grid) {
      this.firstFrameAt[t.id] = presentedEpoch;
    }

    if (t.watchedSentinel && t.grid) {
      for (let y = 0; y < t.grid.rows; y++) {
        const text = t.grid.lines[y]!.chars.join("");
        if (text.includes(t.watchedSentinel)) {
          this.firstCorrectFrameAt[t.id] = presentedEpoch;
          t.watchedSentinel = null;
          break;
        }
      }
    }

    if (t.pendingKeyProbe && t.grid) {
      const probe = t.pendingKeyProbe;
      const row0 = t.grid.lines[0]?.chars.join("") ?? "";
      const curRow = t.grid.lines[t.grid.cursorY]?.chars.join("") ?? "";
      if (row0.includes(probe.expectedChar) || curRow.includes(probe.expectedChar)) {
        const delta = presentedEpoch - probe.sentAtMs;
        if (delta >= 0) {
          this.keyGlyphDeltaMs.push(delta);
          if (this.keyGlyphDeltaMs.length > MAX_KEY_LATENCY_SAMPLES) {
            this.keyGlyphDeltaMs.shift();
          }
        }
        t.pendingKeyProbe = null;
      }
    }

    if (t.lastPresentedAt > 0) {
      const gap = presentedAt - t.lastPresentedAt;
      const expectedInterval = t.tier === "focused" ? 16.67 : 1000 / (t.maxFps ?? 15);
      // Count a drop if gap exceeds 3x the scheduled interval during continuous streaming
      if (gap > expectedInterval * 3 && gap < 1500 && t.totalFramesPresented > 3) {
        t.drops++;
      }
    }
    t.lastPresentedAt = presentedAt;
    t.totalFramesPresented++;
    t.frameTimes.push(presentedAt);
    if (t.frameTimes.length > 240) t.frameTimes.shift();
  }

  private maybeEmitA11y(t: TerminalEntry, now: number): void {
    if (!t.focused || !t.grid) return;
    if (now - t.lastA11yAt < A11Y_THROTTLE_MS) return;
    const lines = t.grid.lines.map((row) => row.chars.join("").trimEnd());
    const joined = lines.join("\n");
    if (joined === t.lastA11yText) return;
    t.lastA11yAt = now;
    t.lastA11yText = joined;
    post({
      type: "a11y_snapshot",
      id: t.id,
      lines,
      cursorX: t.grid.cursorX,
      cursorY: t.grid.cursorY,
    });
  }

  // --- Scrollback paging & LRU cache ---

  private lookupScrollbackRow(
    t: TerminalEntry,
    absLine: number,
  ): { row: ScreenRow; styles: StyleTable } | null {
    const pageIndex = Math.floor(absLine / SCROLLBACK_PAGE_SIZE);
    const cached = t.scrollbackPages.get(pageIndex);
    if (cached) {
      cached.lastUsed = performance.now();
      const idx = absLine - cached.startLine;
      const row = cached.rows[idx];
      return row ? { row, styles: cached.styles } : null;
    }
    this.requestScrollbackPage(t, pageIndex);
    return null;
  }

  private prefetchScrollbackAroundViewport(t: TerminalEntry): void {
    if (!t.grid || t.viewportOffsetLines === 0) return;
    const topAbs = Math.max(0, t.grid.scrollbackLength - t.viewportOffsetLines);
    const startPage = Math.max(0, Math.floor(topAbs / SCROLLBACK_PAGE_SIZE) - 1);
    const endPage = Math.floor((topAbs + t.grid.rows) / SCROLLBACK_PAGE_SIZE);
    for (let p = startPage; p <= endPage; p++) {
      if (p * SCROLLBACK_PAGE_SIZE < t.grid.scrollbackLength) {
        this.requestScrollbackPage(t, p);
      }
    }
  }

  private requestScrollbackPage(t: TerminalEntry, pageIndex: number): void {
    if (t.scrollbackPages.has(pageIndex) || t.inFlightPages.has(pageIndex)) return;
    t.inFlightPages.add(pageIndex);
    const requestId = this.nextServerReqId++;
    this.pendingScrollback.set(requestId, { terminalId: t.id, pageIndex });
    this.sendJson({
      type: "screen_scrollback",
      requestId,
      id: t.id,
      startLine: pageIndex * SCROLLBACK_PAGE_SIZE,
      count: SCROLLBACK_PAGE_SIZE,
    });
  }

  private evictScrollbackCache(t: TerminalEntry): void {
    if (t.scrollbackPages.size <= MAX_CACHED_SCROLLBACK_PAGES) return;
    const entries = [...t.scrollbackPages.entries()].toSorted(
      (a, b) => a[1].lastUsed - b[1].lastUsed,
    );
    const excess = entries.length - MAX_CACHED_SCROLLBACK_PAGES;
    for (let i = 0; i < excess; i++) {
      t.scrollbackPages.delete(entries[i]![0]);
    }
  }

  private scrollToSearchMatch(t: TerminalEntry): void {
    if (!t.grid || t.activeSearchIndex < 0) return;
    const match = t.searchMatches[t.activeSearchIndex];
    if (!match) return;
    const liveTop = t.grid.scrollbackLength;
    if (match.line >= liveTop) {
      t.viewportOffsetLines = 0;
    } else {
      const targetTop = Math.max(0, match.line - Math.floor(t.grid.rows / 2));
      t.viewportOffsetLines = Math.max(0, Math.min(liveTop, liveTop - targetTop));
      this.prefetchScrollbackAroundViewport(t);
    }
  }

  // --- Pointer, mouse reporting, selection & links ---

  private handlePointer(msg: Extract<MainToWorkerMessage, { type: "pointer" }>): void {
    const t = this.terminals.get(msg.id);
    if (!t?.grid || !this.atlas) return;
    const col = Math.max(
      0,
      Math.min(t.cols - 1, Math.floor(msg.xCss / this.atlas.metrics.cellWidthCss)),
    );
    const row = Math.max(
      0,
      Math.min(t.rows - 1, Math.floor(msg.yCss / this.atlas.metrics.cellHeightCss)),
    );
    const absLine = Math.max(0, t.grid.scrollbackLength - t.viewportOffsetLines) + row;
    const modes = t.grid.modes;
    const mouseReporting =
      (modes & (MODE_MOUSE_X10 | MODE_MOUSE_VT200 | MODE_MOUSE_DRAG | MODE_MOUSE_ANY)) !== 0 &&
      !msg.shiftKey;

    if (msg.kind === "wheel") {
      if (mouseReporting) {
        const btn = msg.deltaY < 0 ? 64 : 65;
        this.sendMouseSequence(t, btn, col, row, true, msg);
        return;
      }
      if ((modes & MODE_ALT_SCREEN) !== 0) {
        // Translate wheel to Up/Down arrow keys in alternate screen (less, vim, TUIs)
        const count = Math.max(1, Math.min(5, Math.round(Math.abs(msg.deltaY) / 35)));
        const seq = (msg.deltaY < 0 ? "\x1b[A" : "\x1b[B").repeat(count);
        this.sendBinaryInput(t.id, textEncoder.encode(seq));
        return;
      }
      const step = Math.round(msg.deltaY / 20);
      const next = Math.max(0, Math.min(t.grid.scrollbackLength, t.viewportOffsetLines - step));
      if (next !== t.viewportOffsetLines) {
        t.viewportOffsetLines = next;
        this.prefetchScrollbackAroundViewport(t);
        t.dirty = true;
        this.scheduleRender();
      }
      return;
    }

    if (mouseReporting) {
      if (msg.kind === "down") this.sendMouseSequence(t, msg.button, col, row, true, msg);
      else if (msg.kind === "up") this.sendMouseSequence(t, msg.button, col, row, false, msg);
      else if (
        msg.kind === "move" &&
        ((modes & MODE_MOUSE_ANY) !== 0 || ((modes & MODE_MOUSE_DRAG) !== 0 && msg.buttons !== 0))
      ) {
        const btn = msg.buttons !== 0 ? 32 + msg.button : 35;
        this.sendMouseSequence(t, btn, col, row, true, msg);
      }
      return;
    }

    if (msg.kind === "down" && msg.button === 0) {
      if (msg.metaKey) {
        const link = this.detectLinkAt(t, row, col);
        if (link) {
          post({
            type: "link_activate",
            id: t.id,
            kind: link.kind,
            target: link.target,
            line: link.line,
            col: link.col,
            metaKey: true,
          });
          return;
        }
      }
      t.selecting = true;
      t.selectionAnchor = { line: absLine, col };
      t.selection = null;
      t.dirty = true;
      this.scheduleRender();
      return;
    }

    if (msg.kind === "move") {
      if (t.selecting && (msg.buttons & 1) === 0) {
        t.selecting = false;
      }
      if (t.selecting && t.selectionAnchor) {
        t.selection = {
          startLine: t.selectionAnchor.line,
          startCol: t.selectionAnchor.col,
          endLine: absLine,
          endCol: col,
          block: msg.altKey,
        };
        t.dirty = true;
        this.scheduleRender();
        return;
      }
      const link = this.detectLinkAt(t, row, col);
      const nextHover = link ? { row, startCol: link.startCol, endCol: link.endCol } : null;
      const changed =
        nextHover?.row !== t.hoveredLink?.row ||
        nextHover?.startCol !== t.hoveredLink?.startCol ||
        nextHover?.endCol !== t.hoveredLink?.endCol;
      if (changed) {
        t.hoveredLink = nextHover;
        post({ type: "cursor_shape", id: t.id, cursor: nextHover ? "pointer" : "text" });
        t.dirty = true;
        this.scheduleRender();
      }
      return;
    }

    if (msg.kind === "up") {
      const wasClick = t.selecting && t.selection === null;
      t.selecting = false;
      if (wasClick && msg.button === 0) {
        const link = this.detectLinkAt(t, row, col);
        if (link && link.kind === "url") {
          post({
            type: "link_activate",
            id: t.id,
            kind: link.kind,
            target: link.target,
            line: link.line,
            col: link.col,
            metaKey: msg.metaKey,
          });
        }
      }
      return;
    }

    if (msg.kind === "dblclick") {
      const rowText = this.getRowTextAtAbsLine(t, absLine);
      const bounds = wordBoundsAt(rowText, col);
      t.selection = {
        startLine: absLine,
        startCol: bounds.start,
        endLine: absLine,
        endCol: bounds.end,
        block: false,
      };
      t.dirty = true;
      this.scheduleRender();
      return;
    }

    if (msg.kind === "tripleclick") {
      t.selection = {
        startLine: absLine,
        startCol: 0,
        endLine: absLine,
        endCol: t.cols - 1,
        block: false,
      };
      t.dirty = true;
      this.scheduleRender();
    }
  }

  private sendMouseSequence(
    t: TerminalEntry,
    button: number,
    col: number,
    row: number,
    pressed: boolean,
    mods: { shiftKey: boolean; altKey: boolean; ctrlKey: boolean },
  ): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !t.grid) return;
    let cb = button;
    if (mods.shiftKey) cb |= 4;
    if (mods.altKey) cb |= 8;
    if (mods.ctrlKey) cb |= 16;
    const cx = col + 1;
    const cy = row + 1;
    let seq: string;
    if ((t.grid.modes & MODE_MOUSE_SGR) !== 0) {
      seq = `\x1b[<${cb};${cx};${cy}${pressed ? "M" : "m"}`;
    } else {
      const code = pressed ? cb : 3;
      seq = `\x1b[M${String.fromCharCode(32 + code, 32 + Math.min(223, cx), 32 + Math.min(223, cy))}`;
    }
    this.sendBinaryInput(t.id, textEncoder.encode(seq));
  }

  private getRowAtAbsLine(t: TerminalEntry, absLine: number): ScreenRow | null {
    if (!t.grid) return null;
    const liveTop = t.grid.scrollbackLength;
    if (absLine >= liveTop) {
      return t.grid.lines[absLine - liveTop] ?? null;
    }
    return this.lookupScrollbackRow(t, absLine)?.row ?? null;
  }

  private getRowTextAtAbsLine(t: TerminalEntry, absLine: number): string {
    const r = this.getRowAtAbsLine(t, absLine);
    if (!r) return "";
    let out = "";
    for (let x = 0; x < r.chars.length; x++) {
      if (r.widths[x] === 0) continue; // Wide-char trailing spacer contributes no character
      out += r.chars[x] || " ";
    }
    return out;
  }

  private sliceRowByCols(r: ScreenRow | null, startCol: number, endCol: number): string {
    if (!r) return "";
    const lo = Math.max(0, startCol);
    const hi = Math.min(r.chars.length - 1, endCol);
    let out = "";
    for (let x = lo; x <= hi; x++) {
      if (r.widths[x] === 0) continue;
      out += r.chars[x] || " ";
    }
    return out;
  }

  private extractSelectionText(t: TerminalEntry): string {
    if (!t.selection || !t.grid) return "";
    let { startLine, startCol, endLine, endCol } = t.selection;
    if (startLine > endLine || (startLine === endLine && startCol > endCol)) {
      [startLine, endLine] = [endLine, startLine];
      [startCol, endCol] = [endCol, startCol];
    }
    let result = "";
    for (let line = startLine; line <= endLine; line++) {
      const r = this.getRowAtAbsLine(t, line);
      let chunk: string;
      if (t.selection.block) {
        const lo = Math.min(startCol, endCol);
        const hi = Math.max(startCol, endCol);
        chunk = this.sliceRowByCols(r, lo, hi).trimEnd();
      } else if (startLine === endLine) {
        chunk = this.sliceRowByCols(r, startCol, endCol).trimEnd();
      } else if (line === startLine) {
        chunk = this.sliceRowByCols(r, startCol, t.cols - 1).trimEnd();
      } else if (line === endLine) {
        chunk = this.sliceRowByCols(r, 0, endCol).trimEnd();
      } else {
        chunk = this.sliceRowByCols(r, 0, t.cols - 1).trimEnd();
      }
      if (line > startLine && (t.selection.block || !r?.isWrapped)) {
        result += "\n";
      }
      result += chunk;
    }
    return result;
  }

  private detectLinkAt(
    t: TerminalEntry,
    viewportRow: number,
    col: number,
  ): {
    kind: "url" | "file";
    target: string;
    startCol: number;
    endCol: number;
    line?: number;
    col?: number;
  } | null {
    if (!t.grid) return null;
    const absLine = Math.max(0, t.grid.scrollbackLength - t.viewportOffsetLines) + viewportRow;
    const text = this.getRowTextAtAbsLine(t, absLine);
    if (!text) return null;

    // 1. HTTP/HTTPS URLs
    const urlRe = /https?:\/\/[^\s"'<>()[\]]+/g;
    let m = urlRe.exec(text);
    while (m !== null) {
      const raw = m[0].replace(/[.,;:!?)]+$/, "");
      const start = m.index;
      const end = start + raw.length - 1;
      if (col >= start && col <= end) {
        return { kind: "url", target: raw, startCol: start, endCol: end };
      }
      m = urlRe.exec(text);
    }

    // 2. File paths (explicit prefix /, ./, ../, ~/ or bare worktree file index match)
    const tokenRe = /[^\s"'<>()[\],;]+/g;
    m = tokenRe.exec(text);
    while (m !== null) {
      const raw = m[0].replace(/[.,;!?]+$/, "");
      const start = m.index;
      const end = start + raw.length - 1;
      if (col >= start && col <= end) {
        const locMatch = /^(.+?)(?::(\d+)(?::(\d+))?)?$/.exec(raw);
        const pathPart = locMatch?.[1] ?? raw;
        const lineNum = locMatch?.[2] ? Number(locMatch[2]) : undefined;
        const colNum = locMatch?.[3] ? Number(locMatch[3]) : undefined;

        if (
          pathPart.startsWith("/") ||
          pathPart.startsWith("./") ||
          pathPart.startsWith("../") ||
          pathPart.startsWith("~/")
        ) {
          return {
            kind: "file",
            target: pathPart,
            startCol: start,
            endCol: end,
            line: lineNum,
            col: colNum,
          };
        }

        if (t.worktreePath && pathPart.includes(".")) {
          const idx = this.fileIndexes.get(t.worktreePath);
          if (idx) {
            if (idx.paths.has(pathPart)) {
              return {
                kind: "file",
                target: `${t.worktreePath}/${pathPart}`,
                startCol: start,
                endCol: end,
                line: lineNum,
                col: colNum,
              };
            }
            const byBase = idx.basenames.get(pathPart);
            if (byBase) {
              return {
                kind: "file",
                target: `${t.worktreePath}/${byBase}`,
                startCol: start,
                endCol: end,
                line: lineNum,
                col: colNum,
              };
            }
          }
        }
      }
      m = tokenRe.exec(text);
    }
    return null;
  }

  private collectStats(): GpuWorkerStats {
    const perTerminalFps: GpuWorkerStats["perTerminalFps"] = {};
    let activeCount = 0;
    let hiddenCount = this.longHiddenBenchHandles.length;

    for (const t of this.terminals.values()) {
      if (t.tier === "long_hidden") hiddenCount++;
      else activeCount++;
      const times = t.frameTimes;
      let fps = 0;
      if (times.length >= 2) {
        const spanMs = times.at(-1)! - times[0]!;
        if (spanMs > 0) fps = ((times.length - 1) * 1000) / spanMs;
      }
      perTerminalFps[t.id] = {
        fps: Math.round(fps * 10) / 10,
        drops: t.drops,
        frames: t.totalFramesPresented,
        lastFrameAt: t.lastPresentedAt > 0 ? performance.timeOrigin + t.lastPresentedAt : 0,
      };
    }

    return {
      backend: this.backend?.kind ?? "none",
      gpuDevices: this.backend?.deviceCount ?? 0,
      fallbacks: this.fallbacks,
      atlasBytes: this.atlas?.memoryBytes ?? 0,
      atlasGlyphCount: this.atlas?.glyphCount ?? 0,
      workerFrameSamplesMs: [...this.workerFrameSamplesMs],
      perTerminalFps,
      firstFrameAt: { ...this.firstFrameAt },
      firstCorrectFrameAt: { ...this.firstCorrectFrameAt },
      keyGlyphDeltaMs: [...this.keyGlyphDeltaMs],
      activeTerminalCount: activeCount,
      longHiddenHandleCount: hiddenCount,
      wsBytesReceived: this.wsBytesReceived,
      hiddenBytesReceived: this.hiddenBytesReceived,
      reconnectCount: this.reconnectCount,
    };
  }
}

function wordBoundsAt(line: string, col: number): { start: number; end: number } {
  const isWord = (c: string | undefined) => c !== undefined && /[\w./:-]/.test(c);
  if (!isWord(line[col])) return { start: col, end: col };
  let start = col;
  while (start > 0 && isWord(line[start - 1])) start--;
  let end = col;
  while (end + 1 < line.length && isWord(line[end + 1])) end++;
  return { start, end };
}

const worker = new TerminalRenderWorker();
// Serialize incoming messages through a promise queue so async `init` (fonts + WebGPU device)
// always completes before subsequent `register_terminal` / `set_font` messages run.
let messageQueue: Promise<void> = Promise.resolve();
self.onmessage = (ev: MessageEvent<MainToWorkerMessage>) => {
  const data = ev.data;
  messageQueue = messageQueue.then(() => worker.handleMessage(data)).catch(() => {});
};
