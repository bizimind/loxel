/**
 * The window's terminal renderer, which runs in a worker: gets the screens of the terminals on
 * display from their servers and draws them all on one GPU device, so the window's main thread takes
 * no part in it. See docs/TERMINAL_SCREENS.md.
 */
import type { ScreenServerMessage, ScreenSubscription } from "@/api/screen-protocol";
import {
  decodeHistoryPage,
  encodeAck,
  SCREEN_MSG,
  subscriptionOf,
} from "@/terminal-screen/screen-frame";
import type { SearchMatch, TextRange } from "@/terminal-screen/screen-text";

import { GlyphAtlas } from "./glyph-atlas";
import type { GpuBackend } from "./gpu-backend";
import type {
  CanvasSize,
  FontFaceSource,
  FromRenderer,
  PointerPlace,
  ToRenderer,
  ViewState,
} from "./renderer-messages";
import { changedRows } from "./screen-mirror";
import { ScreensConnection } from "./screens-connection";
import { measureCell, type TerminalLook } from "./terminal-look";
import { sizeCanvas, TerminalView } from "./terminal-view";
import { WebGlBackend } from "./webgl-backend";
import { WebGpuBackend } from "./webgpu-backend";

/**
 * Frames a second for the terminal with the keyboard, for the others on screen, and for one hidden
 * a moment ago: shown again, it has its screen already. One hidden for longer gets none.
 */
export const FOCUSED_RATE = 60;
export const VISIBLE_RATE = 30;
const RECENT_RATE = 10;
/** How long a hidden terminal keeps its screen and its canvas, for one that is shown again soon. */
const KEEP_HIDDEN_MS = 10_000;
const BLINK_MS = 600;
/** How often the main thread hears where the focused terminal's cursor is. */
const REPORT_MS = 100;
/**
 * The focused screen's text is told once it has not changed for a while, or changed for long: nobody
 * can follow text that keeps changing.
 */
const TEXT_QUIET_MS = 300;
const TEXT_MAX_WAIT_MS = 2000;
/** How long a terminal prints nothing before the history it scrolled past is asked for. */
const FILL_QUIET_MS = 300;
const SCROLL_DRAG_MS = 50;
/** How long the scrollbar stays after the last scroll. */
const SCROLLBAR_MS = 800;
/** A backend is made again after it was lost; one that keeps getting lost is given up. */
const MAX_LOSSES = 5;
const LOSS_WINDOW_MS = 60_000;
/**
 * How long the display's next frame can take. When the GPU process dies, a worker's frame callbacks
 * never come again, and only a new worker has them.
 */
const FRAME_TIMEOUT_MS = 1000;

interface MountedView {
  view: TerminalView;
  connection: ScreensConnection;
  socketUrl: string;
  /** Whether it was just shown, and its next frame is what the user waits for. */
  isAwaited: boolean;
  /** Set while it is to be let go once it has been hidden for long enough. */
  releaseTimer: ReturnType<typeof setTimeout> | null;
  scrollbarTimer: ReturnType<typeof setTimeout> | null;
  /** Set while the lines above its screen may be missing. */
  fillTimer: ReturnType<typeof setTimeout> | null;
  lastFrameAt: number;
  /** When it was last drawn at another size: once for each of the display's frames is enough. */
  resizedAt: number;
  /** The canvas it was given and was not drawn on yet. */
  newCanvas: number | null;
  /** The pointer's place while it drags a selection past an edge. */
  dragTimer: ReturnType<typeof setInterval> | null;
  reported: string;
  reportedText: string[];
  /** What is searched for, and the request that began it. */
  search: { text: string; direction: "next" | "previous"; since: number } | null;
  hover: number;
  hoverCells: { line: number; column: number }[];
}

/** What the renderer did, for the Resource Monitor's figures and the benchmark. */
export interface RendererStats {
  backend: string;
  /** Devices or contexts made, and how often one was lost. */
  created: number;
  lost: number;
  atlasBytes: number;
  glyphs: number;
  /** The time each of the last frames took to paint and submit, in milliseconds. */
  frameMs: number[];
}

const MAX_FRAME_SAMPLES = 2000;
/** Less than a frame of any display. */
const MIN_RESIZE_GAP_MS = 4;

export class TerminalRenderer {
  private readonly views = new Map<number, MountedView>();
  /** The canvases the page handed over, by number. */
  private readonly canvases = new Map<number, OffscreenCanvas>();
  /** Those to draw on once there is something to draw with, and their sizes. */
  private readonly unprepared = new Map<number, CanvasSize>();
  private readonly connections = new Map<string, ScreensConnection>();
  private look: TerminalLook | null = null;
  private atlas: GlyphAtlas | null = null;
  private backend: GpuBackend | null = null;
  private startingBackend: Promise<void> | null = null;
  private usedKind: GpuBackend["kind"] | null = null;
  private readonly losses: number[] = [];
  private frameRequest = 0;
  private frameRequestedAt = 0;
  private isWindowVisible = true;
  private readonly dirty = new Set<TerminalView>();
  private blinkTimer: ReturnType<typeof setInterval> | null = null;
  private reportTimer: ReturnType<typeof setTimeout> | null = null;
  private textTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the focused screen's text first changed since it was told. */
  private textChangedAt: number | null = null;
  private lastRequest = 0;
  /** The latest request for a view's selected text, and for its matches. */
  private readonly textRequests = new Map<number, number>();
  private readonly searchRequests = new Map<number, number>();
  private created = 0;
  private readonly frameMs: number[] = [];
  /** Called with the views a frame drew, once it is submitted. */
  onDrawn: ((views: readonly TerminalView[]) => void) | null = null;

  constructor(private readonly post: (message: FromRenderer) => void) {}

  get stats(): RendererStats {
    return {
      backend: this.backend?.kind ?? "none",
      created: this.created,
      lost: this.losses.length,
      atlasBytes: this.backend?.atlasBytes ?? 0,
      glyphs: this.atlas?.glyphCount ?? 0,
      frameMs: this.frameMs,
    };
  }

  /** The view of terminal `terminalId`, for the benchmark and tests. */
  viewOf(terminalId: string): TerminalView | null {
    for (const { view } of this.views.values()) if (view.terminalId === terminalId) return view;
    return null;
  }

  async receive(message: ToRenderer): Promise<void> {
    if (message.type === "look") {
      await this.setLook(message.look, message.fonts);
      return;
    }
    if (message.type === "mount") {
      this.mount(message);
      return;
    }
    if (message.type === "ping") {
      this.post({ type: "pong" });
      this.checkFrames();
      return;
    }
    if (message.type === "window") {
      this.setWindowVisible(message.isVisible);
      return;
    }
    if (message.type === "canvas") {
      this.canvases.set(message.id, message.canvas);
      return;
    }
    if (message.type === "drop-canvas") {
      this.canvases.delete(message.id);
      this.unprepared.delete(message.id);
      return;
    }
    if (message.type === "prepare-canvas") {
      this.unprepared.set(message.id, message.size);
      this.prepareCanvases();
      return;
    }
    if (message.type === "retry-connections") {
      for (const connection of this.connections.values()) connection.retryNow();
      return;
    }
    const mounted = this.views.get(message.view);
    if (mounted) this.receiveFor(mounted, message);
  }

  private receiveFor(
    mounted: MountedView,
    message: Exclude<
      ToRenderer,
      {
        type:
          | "look"
          | "mount"
          | "canvas"
          | "drop-canvas"
          | "prepare-canvas"
          | "retry-connections"
          | "window"
          | "ping";
      }
    >,
  ): void {
    const { view } = mounted;
    switch (message.type) {
      case "unmount":
        this.unmount(mounted);
        return;
      case "show":
        this.show(mounted, message.canvas, message.size);
        return;
      case "settled":
        view.dropReplaced(message.canvases);
        return;
      case "hide":
        this.hide(mounted);
        return;
      case "warm":
        this.warm(mounted, message.canvas, message.size);
        return;
      case "size":
        this.resize(mounted, message.size);
        return;
      case "focus":
        this.focus(mounted, message.isFocused);
        return;
      case "scroll":
      case "scroll-pixels":
        if (message.type === "scroll-pixels") view.scrollByPixels(message.by);
        else if (message.to === "top") view.scrollToTop();
        else if (message.to === "bottom") view.scrollToBottom();
        else view.scrollBy(message.to);
        this.showScrollbar(mounted);
        // At once, as what the user does is: the next frame may be one later than it has to be.
        if (view.isShown) this.draw([view]);
        this.reportSoon();
        return;
      case "select":
        this.select(mounted, message);
        return;
      case "select-word": {
        const cell = view.cellAt(message.at, false);
        if (!cell || view.selection.includes(cell, view.screen?.cols ?? 0)) return;
        view.selection.start(cell, 2, false, view.rowAt);
        view.marksChanged();
        this.reportSelection(mounted);
        return;
      }
      case "select-all":
        view.selectAll();
        this.reportSelection(mounted);
        return;
      case "move-cursor": {
        const data = view.keysTo(message.at);
        if (data) this.post({ type: "keys", view: view.id, data });
        return;
      }
      case "clear-selection":
        this.clearSelection(mounted);
        return;
      case "hover":
        this.hover(mounted, message.at);
        return;
      case "show-link":
        if (message.hover === mounted.hover) this.showLink(mounted, message.range);
        return;
      case "typed":
        this.clearSelection(mounted);
        view.scrollToBottom();
        this.restartBlink();
        return;
      case "search":
        this.search(mounted, message);
        return;
      case "end-search":
        mounted.search = null;
        view.matches = [];
        view.activeMatch = -1;
        view.marksChanged();
        return;
      case "clear":
        mounted.connection.send({ type: "clear", channel: view.id });
        return;
      default:
        message satisfies never;
    }
  }

  // --- Panels

  private mount(message: Extract<ToRenderer, { type: "mount" }>): void {
    const { view: id, terminalId, socketUrl } = message;
    const { look } = this;
    if (!look) throw new Error("A terminal was mounted before the renderer had a font");
    const connection = this.connectionTo(socketUrl);
    const view: TerminalView = new TerminalView(id, terminalId, look, {
      requestHistory: (first, count) => {
        const request = ++this.lastRequest;
        connection.send({ type: "history", channel: id, request, first, count });
        return request;
      },
      changed: () => this.schedule(view),
    });
    const mounted: MountedView = {
      view,
      connection,
      socketUrl,
      isAwaited: true,
      releaseTimer: null,
      scrollbarTimer: null,
      fillTimer: null,
      lastFrameAt: 0,
      resizedAt: 0,
      newCanvas: null,
      dragTimer: null,
      reported: "",
      reportedText: [],
      search: null,
      hover: 0,
      hoverCells: [],
    };
    this.views.set(id, mounted);
    this.subscribe(mounted);
  }

  private unmount(mounted: MountedView): void {
    const { view, connection, socketUrl } = mounted;
    connection.send({ type: "unsubscribe", channel: view.id });
    for (const timer of [mounted.releaseTimer, mounted.scrollbarTimer, mounted.fillTimer]) {
      if (timer !== null) clearTimeout(timer);
    }
    this.stopDragging(mounted);
    this.views.delete(view.id);
    this.textRequests.delete(view.id);
    this.searchRequests.delete(view.id);
    this.dirty.delete(view);
    view.dropCanvas();
    const isUsed = [...this.views.values()].some((other) => other.connection === connection);
    if (isUsed) return;
    connection.close();
    this.connections.delete(socketUrl);
  }

  private rateOf(view: TerminalView): number {
    if (!this.isWindowVisible || view.isReleased) return 0;
    if (!view.isShown) return RECENT_RATE;
    return view.isFocused ? FOCUSED_RATE : VISIBLE_RATE;
  }

  private setWindowVisible(isVisible: boolean): void {
    if (isVisible === this.isWindowVisible) return;
    this.isWindowVisible = isVisible;
    // One asked for before counts from now.
    this.frameRequestedAt = performance.now();
    for (const mounted of this.views.values()) {
      mounted.isAwaited = isVisible && mounted.view.isShown;
      this.sendRate(mounted);
    }
  }

  private prepareCanvases(): void {
    const { backend, look } = this;
    if (!backend || !look) return;
    for (const [id, size] of this.unprepared) {
      const canvas = this.canvases.get(id);
      if (!canvas) continue;
      sizeCanvas(canvas, size);
      backend.createSurface(canvas).dispose(look.theme.background);
    }
    this.unprepared.clear();
  }

  /** Draw a view on canvas `id` from now on, if it is another. */
  private moveTo(mounted: MountedView, id: number, size: CanvasSize): void {
    const { view } = mounted;
    const canvas = this.canvases.get(id);
    if (!canvas || canvas === view.canvas) return;
    view.setCanvas(canvas, size, id);
    mounted.newCanvas = id;
    // The panel forgot it with its last canvas.
    mounted.reported = "";
    if (view.selection.range) this.reportSelection(mounted);
  }

  private show(mounted: MountedView, id: number, size: CanvasSize): void {
    const { view } = mounted;
    this.moveTo(mounted, id, size);
    if (view.isShown) {
      view.redraw();
      return;
    }
    view.isShown = true;
    view.isWarm = false;
    mounted.isAwaited = true;
    if (mounted.releaseTimer !== null) clearTimeout(mounted.releaseTimer);
    mounted.releaseTimer = null;
    view.isReleased = false;
    this.sendRate(mounted);
    this.startBackend();
    view.redraw();
    // What it has may be current, and the next frame of the display is some way off.
    this.draw([view]);
  }

  private resize(mounted: MountedView, size: { cols: number; rows: number } | null): void {
    const { view } = mounted;
    const wasSelected = view.selection.range !== null;
    view.setSize(size);
    if (!view.isDirty || !view.isShown) return;
    if (wasSelected && !view.selection.range) this.reportSelection(mounted);
    this.reportState(mounted);
    const now = performance.now();
    if (now - mounted.resizedAt < MIN_RESIZE_GAP_MS) return;
    mounted.resizedAt = now;
    this.draw([view]);
  }

  private hide(mounted: MountedView): void {
    const { view } = mounted;
    if (!view.isShown) return;
    view.isShown = false;
    this.sendRate(mounted);
    this.dirty.delete(view);
    this.keepForAWhile(mounted);
  }

  private warm(mounted: MountedView, id: number, size: CanvasSize): void {
    const { view } = mounted;
    if (view.isShown) return;
    this.moveTo(mounted, id, size);
    view.isWarm = true;
    if (view.isReleased) {
      view.isReleased = false;
      this.sendRate(mounted);
    }
    this.startBackend();
    view.redraw();
    this.keepForAWhile(mounted);
  }

  /** Let a hidden view go once it was not wanted for a while. */
  private keepForAWhile(mounted: MountedView): void {
    const { view } = mounted;
    if (mounted.releaseTimer !== null) clearTimeout(mounted.releaseTimer);
    mounted.releaseTimer = setTimeout(() => {
      mounted.releaseTimer = null;
      view.release();
      this.sendRate(mounted);
      mounted.reportedText = [];
      this.post({ type: "released", view: view.id });
    }, KEEP_HIDDEN_MS);
  }

  private focus(mounted: MountedView, isFocused: boolean): void {
    const { view } = mounted;
    if (view.isFocused === isFocused) return;
    view.setFocused(isFocused);
    if (view.isShown) this.sendRate(mounted);
    this.restartBlink();
    mounted.reported = "";
    mounted.reportedText = [];
    this.reportSoon();
  }

  // --- The server

  private connectionTo(url: string): ScreensConnection {
    const known = this.connections.get(url);
    if (known) return known;
    const ofThis = () => [...this.views.values()].filter((mounted) => mounted.socketUrl === url);
    const connection = new ScreensConnection(url, {
      subscriptions: () =>
        ofThis()
          .filter(({ view }) => view.isShown)
          .toSorted((one, other) => Number(other.view.isFocused) - Number(one.view.isFocused))
          .map(({ view }) => this.subscriptionOf(view)),
      onOpen: (declared) => this.catchUp(connection, ofThis(), declared),
      onBinary: (message) => this.receiveBinary(connection, message),
      onMessage: (message) => this.receiveAnswer(message),
    });
    this.connections.set(url, connection);
    return connection;
  }

  private subscriptionOf(view: TerminalView): ScreenSubscription {
    const have = view.receiver.announce();
    return { channel: view.id, id: view.terminalId, rate: this.rateOf(view), have };
  }

  private subscribe({ view, connection }: MountedView): void {
    connection.send({ type: "subscribe", ...this.subscriptionOf(view) });
  }

  /** Tell a server what changed since a connection to it was asked for with `declared`. */
  private catchUp(
    connection: ScreensConnection,
    views: readonly MountedView[],
    declared: readonly ScreenSubscription[],
  ): void {
    const known = new Map(declared.map((subscription) => [subscription.channel, subscription]));
    for (const mounted of views) {
      const { view } = mounted;
      const before = known.get(view.id);
      known.delete(view.id);
      if (!before) this.subscribe(mounted);
      else if (before.rate !== this.rateOf(view) || before.have !== view.receiver.version) {
        this.sendRate(mounted);
      }
      this.askAgain(mounted);
    }
    for (const channel of known.keys()) connection.send({ type: "unsubscribe", channel });
  }

  /** Send the requests again that a connection took with it. */
  private askAgain(mounted: MountedView): void {
    const { view, search } = mounted;
    view.askAgain();
    if (this.textRequests.has(view.id)) this.reportSelection(mounted);
    if (search && this.searchRequests.has(view.id))
      this.search(mounted, { ...search, isNew: true });
  }

  private sendRate({ view, connection }: MountedView): void {
    const have = view.receiver.announce();
    connection.send({ type: "rate", channel: view.id, rate: this.rateOf(view), have });
  }

  private receiveBinary(connection: ScreensConnection, message: Uint8Array): void {
    const mounted = this.views.get(subscriptionOf(message));
    if (!mounted) return;
    const { view } = mounted;
    if (message[0] === SCREEN_MSG.history) {
      try {
        view.receiveHistory(decodeHistoryPage(message));
      } catch (error) {
        // Asked for again when the user scrolls: at once could go on without end.
        view.forgetRequests();
        this.post({ type: "log", level: "warn", message: `Unusable history: ${String(error)}` });
      }
      return;
    }
    if (message[0] !== SCREEN_MSG.frame) return;
    const before = view.receiver.screen;
    const frame = view.receiver.receive(message, (error) => {
      this.post({ type: "log", level: "warn", message: error.message });
      connection.send({ type: "restart", channel: view.id });
    });
    if (!frame) return;
    connection.sendBinary(encodeAck(view.id, frame.state.version));
    const wasSelected = view.selection.range !== null;
    view.applyFrame(frame, before);
    // What was selected is gone, as when the program clears the history.
    if (wasSelected && !view.selection.range) this.reportSelection(mounted);
    if (before?.modes !== frame.state.modes || before.cols !== frame.state.cols) {
      this.reportState(mounted);
    }
    if (view.isFocused) this.reportSoon();
    mounted.lastFrameAt = performance.now();
    this.fillSoon(mounted);
    // The one being used is drawn at once, and so is one that was just shown or resized; the others
    // wait for the display's next frame, which draws them together.
    const isResized =
      before?.cols !== frame.state.cols || before.rows.length !== frame.state.rows.length;
    if (view.isShown && (view.isFocused || mounted.isAwaited || isResized)) this.draw([view]);
    mounted.isAwaited = false;
  }

  /** Once the terminal is quiet, have what it printed faster than its screens came. */
  private fillSoon(mounted: MountedView): void {
    const { view } = mounted;
    mounted.fillTimer ??= setTimeout(() => {
      mounted.fillTimer = null;
      if (!view.isShown) return;
      if (performance.now() - mounted.lastFrameAt < FILL_QUIET_MS / 2) this.fillSoon(mounted);
      else view.fillHistory();
    }, FILL_QUIET_MS);
  }

  private receiveAnswer(message: ScreenServerMessage): void {
    const mounted = this.views.get(message.channel);
    if (!mounted) return;
    if (message.type === "text_result") {
      if (this.textRequests.get(message.channel) !== message.request) return;
      this.textRequests.delete(message.channel);
      this.post({ type: "selection", view: message.channel, text: message.text });
      return;
    }
    // While the user types ahead of the answers each still shows its matches, in order.
    if (!mounted.search || message.request < mounted.search.since) return;
    if (message.request === this.searchRequests.get(message.channel)) {
      this.searchRequests.delete(message.channel);
    }
    this.showMatches(mounted, message.result.matches);
  }

  // --- Drawing

  private async setLook(look: TerminalLook, fonts: readonly FontFaceSource[]): Promise<void> {
    const isFirst = this.look === null;
    // Terminals can mount from now on. They are drawn once the font is here.
    this.look = look;
    if (isFirst) this.startBackend();
    await loadFonts(fonts);
    if (this.look !== look) return;
    this.createAtlas(look);
    for (const { view } of this.views.values()) view.setLook(look);
  }

  private createAtlas(look: TerminalLook): void {
    const before = this.atlas;
    const isSame =
      before &&
      !before.isFull &&
      before.devicePixelRatio === look.devicePixelRatio &&
      JSON.stringify(before.font) === JSON.stringify(look.font);
    if (isSame) return;
    const ctx = new OffscreenCanvas(1, 1).getContext("2d");
    if (!ctx) throw new Error("Could not create a canvas to measure the font with");
    const metrics = measureCell(ctx, look.font, look.devicePixelRatio);
    const atlas = new GlyphAtlas(look.font, look.devicePixelRatio, metrics);
    this.atlas = atlas;
    const warmUp = atlas.warmUp();
    const step = () => {
      // Between other messages, and given up with the atlas.
      if (this.atlas === atlas && !warmUp.next().done) setTimeout(step, 0);
    };
    setTimeout(step, 0);
  }

  /** Make the GPU device, or the context where there is none, unless it is there or on its way. */
  private startBackend(): void {
    if (this.backend || this.startingBackend) return;
    this.startingBackend = this.createBackend()
      .then(
        (backend) => {
          // A canvas stays with the kind of context it first had.
          if (this.usedKind !== null && this.usedKind !== backend.kind) {
            backend.dispose();
            this.post({ type: "restart", reason: `${this.usedKind} is no longer available` });
            return;
          }
          this.usedKind = backend.kind;
          this.backend = backend;
          this.created++;
          for (const { view } of this.views.values()) view.dropSurface();
          this.prepareCanvases();
        },
        (error: unknown) => this.post({ type: "unavailable", reason: String(error) }),
      )
      .finally(() => {
        this.startingBackend = null;
      });
  }

  private async createBackend(): Promise<GpuBackend> {
    let isLost = false;
    const onLost = (reason: string) => {
      if (isLost) return;
      isLost = true;
      this.onBackendLost(reason);
    };
    const warn = (message: string) => this.post({ type: "log", level: "warn", message });
    const webgpu = await WebGpuBackend.create(onLost, (error) => warn(`WebGPU: ${error}`)).catch(
      (error: unknown) => {
        warn(`WebGPU failed to start: ${String(error)}`);
        return null;
      },
    );
    const backend = webgpu ?? WebGlBackend.create(onLost);
    if (!backend) throw new Error("Neither WebGPU nor WebGL2 is available");
    return backend;
  }

  /** The device is gone, and what it held: the screens are all here, so they are drawn again. */
  private onBackendLost(reason: string): void {
    const now = performance.now();
    this.losses.push(now);
    this.post({ type: "log", level: "warn", message: `Terminal rendering restarts: ${reason}` });
    this.backend = null;
    if (this.look) this.atlas = null;
    const recent = this.losses.filter((at) => now - at < LOSS_WINDOW_MS);
    if (recent.length > MAX_LOSSES) {
      this.post({ type: "unavailable", reason: `The GPU was lost ${recent.length} times` });
      return;
    }
    if (this.look) this.createAtlas(this.look);
    this.startBackend();
    this.requestFrame();
    setTimeout(() => this.checkFrames(), FRAME_TIMEOUT_MS);
  }

  private schedule(view: TerminalView): void {
    if (!view.isShown && !view.isWarm) return;
    this.dirty.add(view);
    this.requestFrame();
  }

  private requestFrame(): void {
    if (this.frameRequest !== 0) return;
    this.frameRequestedAt = performance.now();
    this.frameRequest = requestAnimationFrame(() => {
      this.frameRequest = 0;
      this.draw([...this.dirty]);
    });
  }

  /** Start over where the display's frames stopped coming, though the window is in view. */
  private checkFrames(): void {
    if (this.frameRequest === 0 || !this.isWindowVisible) return;
    if (performance.now() - this.frameRequestedAt < FRAME_TIMEOUT_MS * 0.9) return;
    this.post({ type: "restart", reason: "its frame callbacks stopped" });
  }

  private draw(views: readonly TerminalView[]): void {
    const { atlas, backend } = this;
    // Whatever is dirty is drawn once there is something to draw it with.
    if (!atlas || !backend || views.length === 0) return;
    const startedAt = performance.now();
    const frames = [];
    const drawn: TerminalView[] = [];
    for (const view of views) {
      this.dirty.delete(view);
      if (!view.isShown && !view.isWarm) continue;
      const drawing = view.paint(atlas, backend);
      if (!drawing) continue;
      frames.push(...drawing);
      drawn.push(view);
    }
    if (atlas.isFull && this.look) {
      this.createAtlas(this.look);
      for (const { view } of this.views.values()) view.marksChanged();
      return;
    }
    if (frames.length === 0) return;
    backend.draw(frames, atlas);
    if (this.frameMs.length >= MAX_FRAME_SAMPLES) this.frameMs.shift();
    this.frameMs.push(performance.now() - startedAt);
    for (const mounted of this.views.values()) {
      if (mounted.newCanvas === null || !drawn.includes(mounted.view)) continue;
      this.post({ type: "drawn", view: mounted.view.id, canvas: mounted.newCanvas });
      mounted.newCanvas = null;
    }
    this.onDrawn?.(drawn);
  }

  // --- The cursor

  private focusedView(): MountedView | null {
    for (const mounted of this.views.values()) if (mounted.view.isFocused) return mounted;
    return null;
  }

  private restartBlink(): void {
    if (this.blinkTimer !== null) clearInterval(this.blinkTimer);
    this.blinkTimer = null;
    const focused = this.focusedView();
    if (!focused) return;
    focused.view.setCursorOn(true);
    this.blinkTimer = setInterval(() => {
      const { view } = focused;
      view.setCursorOn(view.isBlinking ? !view.isCursorOn : true);
    }, BLINK_MS);
  }

  // --- Reports to the main thread

  private reportState(mounted: MountedView): void {
    const state = mounted.view.state();
    if (!state) return;
    this.sendState(mounted, state);
  }

  private sendState(mounted: MountedView, state: ViewState): void {
    const key = JSON.stringify(state);
    if (key === mounted.reported) return;
    mounted.reported = key;
    this.post({ type: "state", view: mounted.view.id, state });
  }

  /** Tell what moves with every frame, for the focused terminal, at a slower pace. */
  private reportSoon(): void {
    this.reportTimer ??= setTimeout(() => {
      this.reportTimer = null;
      const focused = this.focusedView();
      if (focused) this.reportState(focused);
    }, REPORT_MS);
    const now = performance.now();
    this.textChangedAt ??= now;
    const wait = Math.min(TEXT_QUIET_MS, this.textChangedAt + TEXT_MAX_WAIT_MS - now);
    if (this.textTimer !== null) clearTimeout(this.textTimer);
    this.textTimer = setTimeout(
      () => {
        this.textTimer = null;
        this.textChangedAt = null;
        const focused = this.focusedView();
        if (focused) this.reportText(focused);
      },
      Math.max(0, wait),
    );
  }

  private reportText(mounted: MountedView): void {
    const { view } = mounted;
    const text = view.screenText();
    const changed = changedRows(mounted.reportedText, text);
    if (changed.length === 0 && text.length === mounted.reportedText.length) return;
    mounted.reportedText = text;
    this.post({ type: "text", view: view.id, rows: text.length, changed });
  }

  private showScrollbar(mounted: MountedView): void {
    mounted.view.setScrollbarShown(true);
    if (mounted.scrollbarTimer !== null) clearTimeout(mounted.scrollbarTimer);
    mounted.scrollbarTimer = setTimeout(() => {
      mounted.scrollbarTimer = null;
      mounted.view.setScrollbarShown(false);
    }, SCROLLBAR_MS);
  }

  // --- Selecting

  private select(
    mounted: MountedView,
    { action, at, clicks, isBlock }: Extract<ToRenderer, { type: "select" }>,
  ): void {
    const { view } = mounted;
    this.stopDragging(mounted);
    if (action === "end") {
      this.reportSelection(mounted);
      return;
    }
    const cell = view.cellAt(at, clicks === 1);
    if (!cell) return;
    if (action === "start") view.selection.start(cell, clicks, isBlock, view.rowAt);
    else {
      view.extendSelection(cell, at);
      this.dragOn(mounted, at, clicks);
    }
    view.marksChanged();
  }

  /** While the pointer is held past an edge, scroll on and take the lines that come. */
  private dragOn(mounted: MountedView, at: PointerPlace, clicks: number): void {
    const { view } = mounted;
    const lines = view.overshoot(at);
    if (lines === 0) return;
    mounted.dragTimer = setInterval(() => {
      view.scrollBy(lines);
      const cell = view.cellAt(at, clicks === 1);
      if (cell) view.extendSelection(cell, at);
      view.marksChanged();
    }, SCROLL_DRAG_MS);
  }

  private stopDragging(mounted: MountedView): void {
    if (mounted.dragTimer !== null) clearInterval(mounted.dragTimer);
    mounted.dragTimer = null;
  }

  private clearSelection(mounted: MountedView): void {
    if (!mounted.view.selection.range) return;
    mounted.view.selection.clear();
    mounted.view.marksChanged();
    this.reportSelection(mounted);
  }

  private reportSelection(mounted: MountedView): void {
    const { view } = mounted;
    const { range } = view.selection;
    this.textRequests.delete(view.id);
    const text = range && view.textOf(range);
    if (range && text === null) this.requestText(mounted, range);
    else this.post({ type: "selection", view: view.id, text });
  }

  /** Some of the selection is not here: the host has all of it. */
  private requestText({ view, connection }: MountedView, range: TextRange): void {
    const request = ++this.lastRequest;
    this.textRequests.set(view.id, request);
    connection.send({ type: "text", channel: view.id, request, range });
  }

  // --- Links

  private hover(mounted: MountedView, at: PointerPlace | null): void {
    const { view } = mounted;
    const cell = at && view.cellAt(at, false);
    mounted.hover++;
    if (!cell) {
      view.setLink([]);
      return;
    }
    const { text, cells, index, link } = view.lineAt(cell);
    mounted.hoverCells = cells;
    if (index < 0) view.setLink([]);
    this.post({ type: "hovered", view: view.id, hover: mounted.hover, text, index, link });
  }

  private showLink(mounted: MountedView, range: readonly [number, number] | null): void {
    const spans: { line: number; from: number; to: number }[] = [];
    for (const { line, column } of range ? mounted.hoverCells.slice(...range) : []) {
      const last = spans.at(-1);
      if (last?.line === line) last.to = column + 1;
      else spans.push({ line, from: column, to: column + 1 });
    }
    mounted.view.setLink(spans);
  }

  // --- Searching

  private search(
    mounted: MountedView,
    {
      text,
      direction,
      isNew,
    }: Pick<Extract<ToRenderer, { type: "search" }>, "text" | "direction" | "isNew">,
  ): void {
    const { view, connection } = mounted;
    if (!isNew && mounted.search?.text === text && view.matches.length > 0) {
      const step = direction === "next" ? 1 : -1;
      const count = view.matches.length;
      this.activateMatch(mounted, (view.activeMatch + step + count) % count);
      // The output may have moved on: the next step uses what is found meanwhile.
    }
    const request = ++this.lastRequest;
    mounted.search = { text, direction, since: mounted.search?.since ?? request };
    this.searchRequests.set(view.id, request);
    const query = { text, isCaseSensitive: false };
    connection.send({ type: "search", channel: view.id, request, query });
  }

  private showMatches(mounted: MountedView, matches: readonly SearchMatch[]): void {
    const { view } = mounted;
    const active = view.matches[view.activeMatch];
    const known = active
      ? matches.findIndex(
          ({ start }) => start.line === active.start.line && start.column === active.start.column,
        )
      : -1;
    view.matches = matches;
    view.activeMatch = known;
    if (matches.length === 0) this.clearSelection(mounted);
    if (known >= 0 || matches.length === 0) {
      view.marksChanged();
      this.reportMatches(mounted);
    } else this.activateMatch(mounted, 0);
  }

  private activateMatch(mounted: MountedView, index: number): void {
    const { view } = mounted;
    view.activeMatch = index;
    const match = view.matches[index];
    if (match) {
      view.reveal(match.start.line);
      // So that it can be copied, and is still marked once the search ends.
      view.selection.selectRange(match.start, match.end);
      this.reportSelection(mounted);
    }
    view.marksChanged();
    this.reportMatches(mounted);
  }

  private reportMatches({ view }: MountedView): void {
    const { activeMatch, matches } = view;
    this.post({ type: "matches", view: view.id, active: activeMatch + 1, total: matches.length });
  }
}

const loadedFonts = new Map<string, Promise<unknown>>();
/** How long terminals wait for a font: without it they are drawn in the fallback. */
const FONT_TIMEOUT_MS = 2000;

async function loadFonts(faces: readonly FontFaceSource[]): Promise<void> {
  const { fonts } = globalThis as unknown as { fonts: FontFaceSet };
  const loads = faces.map(({ family, source, weight, unicodeRange }) => {
    let load = loadedFonts.get(source + weight);
    if (!load) {
      const face = new FontFace(family, source, {
        weight,
        ...(unicodeRange ? { unicodeRange } : {}),
      });
      fonts.add(face);
      // A local font that is not installed fails to load, and is not needed.
      load = face.load().catch(() => {});
      loadedFonts.set(source + weight, load);
    }
    return load;
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, FONT_TIMEOUT_MS);
  });
  await Promise.race([Promise.all(loads), timeout]);
  clearTimeout(timer);
}
