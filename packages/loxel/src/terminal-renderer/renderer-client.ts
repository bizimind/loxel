/**
 * The main thread's end of the window's terminal renderer: starts its worker, passes messages, and
 * starts it again if it stops answering.
 */
import { frontendLog } from "@/lib/frontend-logger";

import { CanvasPool, type PooledCanvas } from "./canvas-pool";
import type { FontFaceSource, FromRenderer, ToRenderer } from "./renderer-messages";
import type { TerminalLook } from "./terminal-look";

const log = frontendLog.child("terminal");

/** How often the worker has to answer, and how many answers may be missing. */
const PING_MS = 2000;
const MAX_MISSED_PINGS = 3;
/** How often the worker may be started again within `RESTART_WINDOW_MS`. */
const MAX_RESTARTS = 4;
const RESTART_WINDOW_MS = 60_000;

export type ViewMessage = Exclude<Extract<FromRenderer, { view: number }>, { type: "released" }>;
type ToView = Extract<ToRenderer, { view: number }>;
/** A message to a view, without its number. */
export type ViewCommand = ToView extends infer Message
  ? Message extends { type: "mount" | "unmount" | "show" | "hide" }
    ? never
    : Omit<Message, "view">
  : never;

export interface ViewListener {
  /** The view was hidden for a while, and its canvas now belongs to another. */
  onReleased(): void;
  onMessage(message: ViewMessage): void;
  /** The worker was replaced: the view is gone, its canvas too, and has to be mounted again. */
  onRestart(): void;
  /** This window cannot draw terminals from screens. */
  onUnavailable(): void;
}

export interface RendererView {
  send(command: ViewCommand): void;
  /**
   * Have the terminal drawn, and return the canvas that shows it: the one it had, unless it was
   * hidden for long. It keeps the canvas until `onReleased`.
   */
  show(): HTMLCanvasElement;
  hide(): void;
  unmount(): void;
}

/** The faces of the bundled terminal font (index.css), which the worker loads for itself. */
function bundledFonts(): FontFaceSource[] {
  const file = (name: string) => `url("${new URL(`fonts/${name}`, document.baseURI).href}")`;
  const family = "JetBrains Mono NL";
  return [
    { family, source: file("JetBrainsMonoNL-Regular.ttf"), weight: "400" },
    { family, source: file("JetBrainsMonoNL-Bold.ttf"), weight: "700" },
    {
      family,
      source: 'local("STIX Two Math"), local("STIXTwoMath")',
      weight: "400 700",
      unicodeRange: "U+23FA",
    },
  ];
}

interface MountedView {
  listener: ViewListener;
  canvas: PooledCanvas | null;
  isShown: boolean;
}

class RendererClient {
  private worker: Worker | null = null;
  private readonly views = new Map<number, MountedView>();
  private readonly canvases = new CanvasPool(
    (id, canvas) => this.post({ type: "canvas", id, canvas }, [canvas]),
    (id) => this.post({ type: "drop-canvas", id }),
  );
  private lastView = 0;
  private look: TerminalLook | null = null;
  private isUnavailable = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private missedPings = 0;
  /** When the worker was started again. */
  private restarts: number[] = [];

  /** Show terminals in this look from now on. Comes before the first `mount`. */
  setLook(look: TerminalLook): void {
    if (JSON.stringify(look) === JSON.stringify(this.look)) return;
    this.look = look;
    this.start();
    this.post({ type: "look", look, fonts: bundledFonts() });
    this.canvases.fillSoon();
  }

  /** Add a terminal, hidden at first; null when the renderer cannot draw in this window. */
  mount(
    options: { terminalId: string; socketUrl: string },
    listener: ViewListener,
  ): RendererView | null {
    if (this.isUnavailable) return null;
    this.start();
    const view = ++this.lastView;
    const mounted: MountedView = { listener, canvas: null, isShown: false };
    this.views.set(view, mounted);
    this.post({ type: "mount", view, ...options });
    const isMounted = () => this.views.get(view) === mounted;
    return {
      show: () => {
        mounted.canvas ??= this.canvases.take();
        mounted.isShown = true;
        if (isMounted()) this.post({ type: "show", view, canvas: mounted.canvas.id });
        return mounted.canvas.element;
      },
      hide: () => {
        mounted.isShown = false;
        if (isMounted()) this.post({ type: "hide", view });
      },
      send: (command) => {
        if (isMounted()) this.post({ ...command, view } as ToRenderer);
      },
      unmount: () => {
        if (!isMounted()) return;
        this.views.delete(view);
        this.post({ type: "unmount", view });
        if (mounted.canvas) this.canvases.give(mounted.canvas);
        mounted.canvas = null;
      },
    };
  }

  /** The worker let go of a hidden view's canvas. */
  private release(view: number): void {
    const mounted = this.views.get(view);
    if (!mounted?.canvas) return;
    if (mounted.isShown) {
      // Shown again before it could hear of it: the canvas is still this view's.
      this.post({ type: "show", view, canvas: mounted.canvas.id });
      return;
    }
    this.canvases.give(mounted.canvas);
    mounted.canvas = null;
    mounted.listener.onReleased();
  }

  private post(message: ToRenderer, transfer: Transferable[] = []): void {
    this.worker?.postMessage(message, transfer);
  }

  private start(): void {
    if (this.worker || this.isUnavailable) return;
    const worker = new Worker(new URL("./renderer-worker.ts", import.meta.url), {
      type: "module",
      name: "terminal-renderer",
    });
    this.worker = worker;
    this.missedPings = 0;
    worker.addEventListener("message", ({ data }: MessageEvent<FromRenderer>) => {
      if (this.worker === worker) this.receive(data);
    });
    worker.addEventListener("error", (event) => {
      log.error("The terminal renderer threw an error", { message: event.message });
    });
    window.addEventListener("online", this.retryConnections);
    document.addEventListener("visibilitychange", this.sendVisibility);
    this.sendVisibility();
    this.pingTimer ??= setInterval(() => this.ping(), PING_MS);
  }

  private readonly retryConnections = () => this.post({ type: "retry-connections" });
  private readonly sendVisibility = () =>
    this.post({ type: "window", isVisible: document.visibilityState === "visible" });

  private receive(message: FromRenderer): void {
    switch (message.type) {
      case "pong":
        this.missedPings = 0;
        return;
      case "released":
        this.release(message.view);
        return;
      case "log":
        log[message.level](message.message);
        return;
      case "restart":
        this.restart(message.reason);
        return;
      case "unavailable":
        this.giveUp(message.reason);
        return;
      case "state":
      case "selection":
      case "keys":
      case "hovered":
      case "matches":
      case "text":
        this.views.get(message.view)?.listener.onMessage(message);
        return;
      default:
        message satisfies never;
    }
  }

  private stop(): void {
    this.worker?.terminate();
    this.worker = null;
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    window.removeEventListener("online", this.retryConnections);
    document.removeEventListener("visibilitychange", this.sendVisibility);
  }

  /** A worker that crashed or hangs does not say so: it stops answering. */
  private ping(): void {
    if (this.views.size === 0) return;
    if (this.missedPings >= MAX_MISSED_PINGS) {
      this.restart("it stopped answering");
      return;
    }
    this.missedPings++;
    this.post({ type: "ping" });
  }

  private giveUp(reason: string): void {
    log.warn("Terminals are drawn by xterm.js instead", { reason });
    this.isUnavailable = true;
    this.stop();
    const lost = [...this.views.values()];
    this.views.clear();
    for (const { listener } of lost) listener.onUnavailable();
  }

  private restart(reason: string): void {
    const now = performance.now();
    this.restarts = [...this.restarts.filter((at) => now - at < RESTART_WINDOW_MS), now];
    if (this.restarts.length > MAX_RESTARTS) {
      this.giveUp(`it had to start again ${this.restarts.length} times: ${reason}`);
      return;
    }
    log.warn("Starting the terminal renderer again", { reason, views: this.views.size });
    this.stop();
    const lost = [...this.views.values()];
    this.views.clear();
    this.canvases.clear();
    const { look } = this;
    this.look = null;
    if (look) this.setLook(look);
    for (const { listener } of lost) listener.onRestart();
  }
}

/** One for the window, whatever number of terminals it shows. */
export const terminalRenderer = new RendererClient();
