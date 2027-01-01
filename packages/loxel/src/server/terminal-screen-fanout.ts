/**
 * Server-side fan-out for the GPU render worker's screen-streaming WebSocket (`/ws/terminal-screen`).
 *
 * - Routes screen subscriptions, tier changes (`focused`, `visible`, `recently_hidden`, `long_hidden`),
 *   acks, resyncs, scrollback page fetches, full-history searches, resizes, and input between window
 *   render workers and `TerminalManager`.
 * - Single-viewer fast path: forwards binary `0x03` screen frames directly from the terminal host to
 *   the render worker with zero re-encoding, letting the host pace via `ackScreen`.
 * - Multi-viewer path: mirrors the host's screen once in the server and encodes independent per-viewer
 *   deltas at each viewer's own tier rate and ack revision, so a 15fps or high-latency viewer never
 *   slows down a 60fps focused viewer (E9).
 * - Long-hidden guarantee (B2): viewers in `long_hidden` (or `recently_hidden` with 0 fps) receive
 *   0 bytes, and when no viewer of a session is active, the host itself stops diffing/streaming.
 */
import {
  type ScreenGridState,
  type SubscriptionTier,
  applyScreenFrame,
  createScreenGrid,
  decodeScreenFrame,
} from "@/api/terminal-screen-protocol";
import type { TerminalEnd, TerminalNotice } from "@/api/ws-protocol";
import { type ScreenEngine, SessionScreenDeltaEncoder } from "@/terminal-host";

import { logger } from "./logger";

const log = logger.child("terminal");

export interface ScreenViewerSink {
  readonly id: string;
  sendBinary(frame: Uint8Array): void;
  sendJson(message: object): void;
}

export interface ScreenHostBridge {
  subscribeScreen(id: string, tier: SubscriptionTier, maxFps?: number): void;
  ackScreen(id: string, rev: number): void;
  resyncScreen(id: string): void;
}

const TIER_RANK: Record<SubscriptionTier, number> = {
  long_hidden: 0,
  recently_hidden: 1,
  visible: 2,
  focused: 3,
};

function defaultMaxFpsForTier(tier: SubscriptionTier): number {
  switch (tier) {
    case "focused":
      return 60;
    case "visible":
      return 15;
    case "recently_hidden":
    case "long_hidden":
    default:
      return 0;
  }
}

interface ViewerEntry {
  sink: ScreenViewerSink;
  tier: SubscriptionTier;
  maxFps: number;
  lastSentAt: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
  dirty: boolean;
}

class MirrorEngine implements ScreenEngine {
  constructor(private readonly source: ScreenGridState) {}

  get cols(): number {
    return this.source.cols;
  }

  get rows(): number {
    return this.source.rows;
  }

  snapshotViewport(target: ScreenGridState): void {
    if (target.cols !== this.source.cols || target.rows !== this.source.rows) {
      target.cols = this.source.cols;
      target.rows = this.source.rows;
      target.lines = Array.from({ length: this.source.rows }, () => ({
        isWrapped: false,
        chars: new Array<string>(this.source.cols).fill(""),
        widths: new Uint8Array(this.source.cols).fill(1),
        styles: new Uint16Array(this.source.cols),
      }));
    }
    for (let y = 0; y < this.source.rows; y++) {
      const src = this.source.lines[y]!;
      const dst = target.lines[y]!;
      dst.isWrapped = src.isWrapped;
      for (let x = 0; x < this.source.cols; x++) {
        dst.chars[x] = src.chars[x]!;
        dst.widths[x] = src.widths[x]!;
        const st = this.source.styles.get(src.styles[x]!);
        dst.styles[x] = target.styles.intern(st.fg, st.bg, st.flags);
      }
    }
    target.scrollbackLength = this.source.scrollbackLength;
    target.scrollbackVersion = this.source.scrollbackVersion;
    target.cursorX = this.source.cursorX;
    target.cursorY = this.source.cursorY;
    target.cursorVisible = this.source.cursorVisible;
    target.cursorStyle = this.source.cursorStyle;
    target.cursorBlink = this.source.cursorBlink;
    target.modes = this.source.modes;
    target.title = this.source.title;
  }

  readScrollbackPage() {
    return {
      startLine: 0,
      totalScrollbackLines: 0,
      styles: createScreenGrid(1, 1).styles,
      rows: [],
    };
  }

  searchAllHistory() {
    return { matches: [], truncated: false };
  }

  dispose(): void {}
}

interface SessionScreenState {
  id: string;
  viewers: Map<string, ViewerEntry>;
  effectiveTier: SubscriptionTier;
  effectiveMaxFps: number;
  /** Used when > 1 active viewer needs independent rate/ack state-sync. */
  mirrorGrid: ScreenGridState | null;
  mirrorEncoder: SessionScreenDeltaEncoder | null;
}

export class TerminalScreenFanout {
  private readonly sessions = new Map<string, SessionScreenState>();

  constructor(private readonly bridge: ScreenHostBridge) {}

  subscribe(
    terminalId: string,
    sink: ScreenViewerSink,
    tier: SubscriptionTier,
    maxFps?: number,
  ): void {
    let state = this.sessions.get(terminalId);
    if (!state) {
      state = {
        id: terminalId,
        viewers: new Map(),
        effectiveTier: "long_hidden",
        effectiveMaxFps: 0,
        mirrorGrid: null,
        mirrorEncoder: null,
      };
      this.sessions.set(terminalId, state);
    }

    const fps = maxFps ?? defaultMaxFpsForTier(tier);
    const existing = state.viewers.get(sink.id);
    const prevTier = existing?.tier ?? "long_hidden";
    if (existing) {
      existing.tier = tier;
      existing.maxFps = fps;
      if (fps === 0 && existing.flushTimer) {
        clearTimeout(existing.flushTimer);
        existing.flushTimer = null;
      }
    } else {
      state.viewers.set(sink.id, {
        sink,
        tier,
        maxFps: fps,
        lastSentAt: 0,
        flushTimer: null,
        dirty: false,
      });
    }

    const activeViewers = this.activeViewers(state);
    if (activeViewers.length > 1 && !state.mirrorEncoder) {
      this.enableMirror(state);
    } else if (state.mirrorEncoder) {
      if (fps > 0) {
        state.mirrorEncoder.addSubscriber(sink.id);
      } else {
        state.mirrorEncoder.removeSubscriber(sink.id);
      }
    }

    const prevHostTier = state.effectiveTier;
    this.recomputeHostSubscription(state);

    // If transitioning from hidden to visible/focused, request a fresh snapshot immediately
    // (skip when recomputeHostSubscription already upgraded the host from long_hidden, which
    // immediately emits a snapshot on its own).
    if (TIER_RANK[prevTier] <= TIER_RANK.recently_hidden && fps > 0) {
      if (state.mirrorEncoder && state.mirrorGrid && state.mirrorGrid.rev > 0) {
        state.mirrorEncoder.requestResync(sink.id);
        this.flushMirrorViewer(state, state.viewers.get(sink.id)!);
      } else if (prevHostTier !== "long_hidden") {
        this.bridge.resyncScreen(terminalId);
      }
    }
  }

  unsubscribe(terminalId: string, viewerId: string): void {
    const state = this.sessions.get(terminalId);
    if (!state) return;
    const viewer = state.viewers.get(viewerId);
    if (!viewer) return;
    if (viewer.flushTimer) clearTimeout(viewer.flushTimer);
    state.viewers.delete(viewerId);
    state.mirrorEncoder?.removeSubscriber(viewerId);

    if (state.viewers.size === 0) {
      this.sessions.delete(terminalId);
      if (state.effectiveTier !== "long_hidden") {
        this.bridge.subscribeScreen(terminalId, "long_hidden", 0);
      }
      return;
    }

    // Return to zero-copy single-viewer pass-through once <= 1 active viewer remains
    if (state.mirrorEncoder && this.activeViewers(state).length <= 1) {
      state.mirrorEncoder = null;
      state.mirrorGrid = null;
      for (const v of state.viewers.values()) {
        if (v.flushTimer) {
          clearTimeout(v.flushTimer);
          v.flushTimer = null;
        }
      }
      this.recomputeHostSubscription(state);
      const remaining = this.activeViewers(state)[0];
      if (remaining) this.bridge.resyncScreen(terminalId);
      return;
    }

    this.recomputeHostSubscription(state);
  }

  unsubscribeAll(viewerId: string): void {
    for (const terminalId of [...this.sessions.keys()]) {
      this.unsubscribe(terminalId, viewerId);
    }
  }

  hasViewers(terminalId: string): boolean {
    const state = this.sessions.get(terminalId);
    return state !== undefined && state.viewers.size > 0;
  }

  ack(terminalId: string, viewerId: string, rev: number): void {
    const state = this.sessions.get(terminalId);
    if (!state) return;
    const viewer = state.viewers.get(viewerId);
    if (!viewer) return;

    if (state.mirrorEncoder) {
      state.mirrorEncoder.ack(viewerId, rev);
      if (viewer.dirty && viewer.maxFps > 0) {
        this.scheduleMirrorFlush(state, viewer);
      }
      return;
    }

    // Single-viewer direct pass-through: forward ack directly to host
    this.bridge.ackScreen(terminalId, rev);
  }

  resync(terminalId: string, viewerId: string): void {
    const state = this.sessions.get(terminalId);
    if (!state) return;
    const viewer = state.viewers.get(viewerId);
    if (!viewer || viewer.maxFps === 0) return;

    if (state.mirrorEncoder) {
      if (viewer.flushTimer !== null) {
        clearTimeout(viewer.flushTimer);
        viewer.flushTimer = null;
      }
      state.mirrorEncoder.requestResync(viewerId);
      this.flushMirrorViewer(state, viewer);
      return;
    }
    this.bridge.resyncScreen(terminalId);
  }

  /** Deliver a binary `0x03` screen frame received from the terminal host. */
  onHostScreenFrame(terminalId: string, frame: Uint8Array): void {
    const state = this.sessions.get(terminalId);
    if (!state) return;
    const active = this.activeViewers(state);
    if (active.length === 0) return;

    // Fast path: 1 active viewer and no mirror -> zero-copy forward
    if (active.length === 1 && !state.mirrorEncoder) {
      active[0]!.sink.sendBinary(frame);
      return;
    }

    // Multi-viewer mirror path
    if (!state.mirrorEncoder) this.enableMirror(state);
    const decoded = decodeScreenFrame(frame);
    const mirrorGrid = state.mirrorGrid!;
    const applied = applyScreenFrame(mirrorGrid, decoded);
    if (!applied.applied || applied.checksumMismatch) {
      log.warn(`Screen mirror desynced for ${terminalId.slice(0, 8)}, requesting resync`);
      this.bridge.resyncScreen(terminalId);
      return;
    }
    // Ack host immediately so fast viewers are never held back by slow ones
    this.bridge.ackScreen(terminalId, decoded.rev);

    state.mirrorEncoder!.markDirty();
    for (const viewer of active) {
      viewer.dirty = true;
      this.scheduleMirrorFlush(state, viewer);
    }
  }

  onSessionExit(terminalId: string, end: TerminalEnd): void {
    const state = this.sessions.get(terminalId);
    if (!state) return;
    for (const viewer of state.viewers.values()) {
      if (viewer.flushTimer) clearTimeout(viewer.flushTimer);
      viewer.sink.sendJson({ type: "terminal_exit", id: terminalId, ...end });
    }
    this.sessions.delete(terminalId);
  }

  onSessionNotice(terminalId: string, notice: TerminalNotice): void {
    const state = this.sessions.get(terminalId);
    if (!state) return;
    for (const viewer of state.viewers.values()) {
      viewer.sink.sendJson({ type: "terminal_notice", id: terminalId, ...notice });
    }
  }

  private activeViewers(state: SessionScreenState): ViewerEntry[] {
    const out: ViewerEntry[] = [];
    for (const v of state.viewers.values()) {
      if (v.maxFps > 0 && v.tier !== "long_hidden") out.push(v);
    }
    return out;
  }

  private enableMirror(state: SessionScreenState): void {
    state.mirrorGrid = createScreenGrid(80, 24);
    state.mirrorEncoder = new SessionScreenDeltaEncoder(
      state.id,
      new MirrorEngine(state.mirrorGrid),
    );
    for (const v of this.activeViewers(state)) {
      state.mirrorEncoder.addSubscriber(v.sink.id);
    }
    // Request a snapshot from the host to seed the mirror cleanly
    this.bridge.resyncScreen(state.id);
  }

  private recomputeHostSubscription(state: SessionScreenState): void {
    let bestTier: SubscriptionTier = "long_hidden";
    let bestFps = 0;
    for (const v of state.viewers.values()) {
      if (TIER_RANK[v.tier] > TIER_RANK[bestTier]) bestTier = v.tier;
      if (v.maxFps > bestFps) bestFps = v.maxFps;
    }
    if (bestTier !== state.effectiveTier || bestFps !== state.effectiveMaxFps) {
      state.effectiveTier = bestTier;
      state.effectiveMaxFps = bestFps;
      this.bridge.subscribeScreen(state.id, bestTier, bestFps);
    }
  }

  private scheduleMirrorFlush(state: SessionScreenState, viewer: ViewerEntry): void {
    if (!state.mirrorEncoder || viewer.maxFps <= 0) return;
    if (!state.mirrorEncoder.canSend(viewer.sink.id)) return;
    if (viewer.flushTimer !== null) return;
    const interval = Math.max(1, Math.floor(1000 / viewer.maxFps));
    const elapsed = performance.now() - viewer.lastSentAt;
    const delay = Math.max(0, interval - elapsed);
    if (delay === 0) {
      this.flushMirrorViewer(state, viewer);
      return;
    }
    viewer.flushTimer = setTimeout(() => {
      viewer.flushTimer = null;
      this.flushMirrorViewer(state, viewer);
    }, delay);
  }

  private flushMirrorViewer(state: SessionScreenState, viewer: ViewerEntry): void {
    if (!state.mirrorEncoder || viewer.maxFps <= 0) return;
    const frame = state.mirrorEncoder.encodeNextFrame(viewer.sink.id);
    if (!frame) return;
    viewer.dirty = false;
    viewer.lastSentAt = performance.now();
    viewer.sink.sendBinary(frame);
  }
}

/**
 * Benchmark helper for B2: subscribes `totalSessions` (1,000) sessions in `long_hidden` tier,
 * feeds busy TUI frames into `busySessions` (100) of them, and returns exact bytes sent to the
 * renderer (must be 0).
 */
export async function measureLongHiddenBytes(options: {
  totalSessions: number;
  busySessions: number;
  framesPerBusy: number;
}): Promise<number> {
  let bytesReceivedByRenderer = 0;
  const hostSubscriptions = new Map<string, SubscriptionTier>();
  const fanout = new TerminalScreenFanout({
    subscribeScreen: (id, tier) => {
      hostSubscriptions.set(id, tier);
    },
    ackScreen: () => {},
    resyncScreen: () => {},
  });

  const sink: ScreenViewerSink = {
    id: "window-1",
    sendBinary: (frame) => {
      bytesReceivedByRenderer += frame.byteLength;
    },
    sendJson: (msg) => {
      bytesReceivedByRenderer += Buffer.byteLength(JSON.stringify(msg));
    },
  };

  const ids = Array.from({ length: options.totalSessions }, () => crypto.randomUUID());
  for (const id of ids) {
    fanout.subscribe(id, sink, "long_hidden", 0);
  }

  const fakeFrame = new Uint8Array(4096);
  for (let i = 0; i < options.busySessions; i++) {
    const id = ids[i]!;
    if (hostSubscriptions.get(id) === "long_hidden" || !hostSubscriptions.has(id)) {
      // Host emits nothing for long_hidden; even if a stray frame arrived, fanout drops it too:
      fanout.onHostScreenFrame(id, fakeFrame);
    }
  }

  fanout.unsubscribeAll("window-1");
  return bytesReceivedByRenderer;
}
