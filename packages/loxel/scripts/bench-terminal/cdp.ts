/**
 * A small Chrome DevTools Protocol client over one browser WebSocket, with flat sessions. The
 * benchmark uses it instead of Playwright, whose driver changes how pages are throttled.
 */

/** No call takes as long; one whose answer got lost, as when the Mac slept, must not wait forever. */
const CALL_TIMEOUT_MS = 120_000;

type Params = Record<string, unknown>;
type Listener = (params: Params, sessionId: string | undefined) => void;

interface Reply {
  id?: number;
  method?: string;
  params?: Params;
  result?: Params;
  error?: { message: string };
  sessionId?: string;
}

export class Cdp {
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    { method: string; resolve: (result: Params) => void; reject: (error: Error) => void }
  >();
  private readonly listeners = new Map<string, Set<Listener>>();

  private constructor(private readonly socket: WebSocket) {
    socket.addEventListener("message", (event) => this.receive(JSON.parse(String(event.data))));
    socket.addEventListener("close", () => {
      for (const { method, reject } of this.waiting.values()) {
        reject(new Error(`${method}: the browser closed the connection`));
      }
      this.waiting.clear();
    });
  }

  static connect(url: string): Promise<Cdp> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener("open", () => resolve(new Cdp(socket)), { once: true });
      socket.addEventListener("error", () => reject(new Error(`Could not connect to ${url}`)), {
        once: true,
      });
    });
  }

  send(method: string, params: Params = {}, sessionId?: string): Promise<Params> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiting.delete(id)) reject(new Error(`${method} was not answered`));
      }, CALL_TIMEOUT_MS);
      const settle =
        <T>(done: (value: T) => void) =>
        (value: T) => {
          clearTimeout(timer);
          done(value);
        };
      this.waiting.set(id, { method, resolve: settle(resolve), reject: settle(reject) });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  on(method: string, listener: Listener): () => void {
    const listeners = this.listeners.get(method) ?? new Set();
    listeners.add(listener);
    this.listeners.set(method, listeners);
    return () => listeners.delete(listener);
  }

  close(): void {
    this.socket.close();
  }

  private receive(message: Reply): void {
    if (message.id !== undefined) {
      const waiting = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (!waiting) return;
      if (message.error) waiting.reject(new Error(`${waiting.method}: ${message.error.message}`));
      else waiting.resolve(message.result ?? {});
      return;
    }
    if (!message.method) return;
    for (const listener of this.listeners.get(message.method) ?? []) {
      listener(message.params ?? {}, message.sessionId);
    }
  }
}

interface EvaluateResult {
  result?: { value?: unknown };
  exceptionDetails?: { text: string; exception?: { description?: string } };
}

/** One page or worker target. */
export class CdpTarget {
  constructor(
    readonly cdp: Cdp,
    readonly sessionId: string,
  ) {}

  send(method: string, params: Params = {}): Promise<Params> {
    return this.cdp.send(method, params, this.sessionId);
  }

  on(method: string, listener: (params: Params) => void): () => void {
    return this.cdp.on(method, (params, sessionId) => {
      if (sessionId === this.sessionId) listener(params);
    });
  }

  /** Run `fn` in the target with JSON arguments, and return its (awaited) JSON result. */
  async evaluate<A extends readonly unknown[], R>(
    fn: (...args: A) => R | Promise<R>,
    ...args: A
  ): Promise<R> {
    return (await this.evaluateSource(`(${fn.toString()})(...${JSON.stringify(args)})`)) as R;
  }

  async evaluateSource(expression: string): Promise<unknown> {
    const reply = (await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })) as EvaluateResult;
    if (reply.exceptionDetails) {
      const { exception, text } = reply.exceptionDetails;
      throw new Error(`In the page: ${exception?.description ?? text}`);
    }
    return reply.result?.value;
  }

  /** Poll until `fn` returns something truthy. */
  async waitFor<A extends readonly unknown[], R>(
    fn: (...args: A) => R | Promise<R>,
    args: A,
    { timeoutMs = 20_000, what = fn.toString().slice(0, 80) } = {},
  ): Promise<R> {
    const deadline = performance.now() + timeoutMs;
    for (;;) {
      const value = await this.evaluate(fn, ...args).catch((error: unknown) => {
        if (performance.now() > deadline) throw error;
        return undefined;
      });
      if (value) return value as R;
      if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await Bun.sleep(20);
    }
  }
}
