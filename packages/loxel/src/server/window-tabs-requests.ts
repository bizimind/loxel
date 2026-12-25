/**
 * What `loxel tabs` and `loxel group` ask a window: the server sends it a request
 * (`tabs_request`, `tabs_command_request`) and holds the CLI's until the window answers. See
 * docs/TERMINALS.md#listing-tabs.
 */
import type { z } from "zod";

interface PendingRequest<W, A> {
  window: W;
  answer: PromiseWithResolvers<A>;
}

interface WindowTabsRequestsOptions {
  /** How long a window has to answer. */
  timeoutMs: number;
  /** The error for a null or malformed answer. */
  unreadable: string;
}

/** The requests waiting for an `A`; `W` is the window's connection. */
export class WindowTabsRequests<W, A> {
  private readonly pending = new Map<string, PendingRequest<W, A>>();

  constructor(
    private readonly schema: z.ZodType<A>,
    private readonly options: WindowTabsRequestsOptions,
  ) {}

  /**
   * Ask `window` with `send`, and resolve to its answer. Rejects when the window failed, goes away,
   * or does not answer in time.
   */
  async ask(window: W, send: (requestId: string) => void): Promise<A> {
    const requestId = crypto.randomUUID();
    const answer = Promise.withResolvers<A>();
    this.pending.set(requestId, { window, answer });
    const timer = setTimeout(
      () => answer.reject(new Error("The Loxel window did not answer in time")),
      this.options.timeoutMs,
    );
    try {
      send(requestId);
      return await answer.promise;
    } finally {
      clearTimeout(timer);
      this.pending.delete(requestId);
    }
  }

  /** A window's answer; one from another window than the one asked is ignored. */
  answer(window: W, requestId: string, answer: unknown): void {
    const request = this.pending.get(requestId);
    if (request?.window !== window) return;
    const parsed = this.schema.safeParse(answer);
    if (parsed.success) request.answer.resolve(parsed.data);
    else request.answer.reject(new Error(this.options.unreadable));
  }

  windowClosed(window: W): void {
    for (const request of this.pending.values()) {
      if (request.window !== window) continue;
      request.answer.reject(new Error("The Loxel window closed before it answered"));
    }
  }
}
