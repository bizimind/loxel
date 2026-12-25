/**
 * What `loxel tabs` asks a window: the server sends it `tabs_request` and holds the CLI's request
 * until the window answers. See docs/TERMINALS.md#listing-tabs.
 */
import { type WindowTabs, WindowTabsSchema } from "@/api/tabs-model";

/** How long a window has to answer: it only reads its layout, so one this late is stuck. */
const ANSWER_TIMEOUT_MS = 5000;

interface PendingRequest<W> {
  window: W;
  answer: PromiseWithResolvers<WindowTabs>;
}

/** The requests waiting for an answer; `W` is the window's connection. */
export class WindowTabsRequests<W> {
  private readonly pending = new Map<string, PendingRequest<W>>();

  constructor(private readonly timeoutMs = ANSWER_TIMEOUT_MS) {}

  /**
   * Ask `window` with `send`, and resolve to its answer. Rejects when it could not read its layout,
   * goes away, or does not answer in time.
   */
  async ask(window: W, send: (requestId: string) => void): Promise<WindowTabs> {
    const requestId = crypto.randomUUID();
    const answer = Promise.withResolvers<WindowTabs>();
    this.pending.set(requestId, { window, answer });
    const timer = setTimeout(
      () => answer.reject(new Error("The Loxel window did not answer in time")),
      this.timeoutMs,
    );
    try {
      send(requestId);
      return await answer.promise;
    } finally {
      clearTimeout(timer);
      this.pending.delete(requestId);
    }
  }

  /** A window's `tabs_answer`; one from another window than the one asked is ignored. */
  answer(window: W, requestId: string, tabs: unknown): void {
    const request = this.pending.get(requestId);
    if (request?.window !== window) return;
    const parsed = WindowTabsSchema.safeParse(tabs);
    if (parsed.success) request.answer.resolve(parsed.data);
    else request.answer.reject(new Error("The Loxel window could not read its layout"));
  }

  windowClosed(window: W): void {
    for (const request of this.pending.values()) {
      if (request.window !== window) continue;
      request.answer.reject(new Error("The Loxel window closed before it answered"));
    }
  }
}
