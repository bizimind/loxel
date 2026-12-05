/**
 * The `loxel --control` requests the server relays: each waits for the window it was sent to to
 * answer, then keeps the answer for the CLI to read. The server holds no grants (Electron main
 * does): it only remembers which terminals were allowed control, and the endpoint of each one's
 * latest grant for `loxel browser`, to tell the windows when one ends.
 * Kept in memory only: a request a restart drops is one the CLI reports and can make again. See
 * docs/BROWSER_CONTROL_SPEC.md.
 */
import {
  BROWSER_CONTROL_ANSWER_MS,
  type BrowserControlResult,
  type BrowserControlStatus,
} from "@/api/browser-control-model";

/** Like the agents' terminals waiting for an answer: plenty, while a runaway loop cannot grow it. */
const MAX_PENDING = 100;
/** How long an answer stays for the CLI, which polls every half second, to read. */
const RESULT_TTL_MS = 60_000;
/**
 * A request still pending this long gets a `timeout` answer: the window withdraws its bar after
 * `BROWSER_CONTROL_ANSWER_MS`, and one that closed or lost its server meanwhile never answers.
 */
const PENDING_TTL_MS = BROWSER_CONTROL_ANSWER_MS + 60_000;

const TIMED_OUT: BrowserControlResult = {
  status: "refused",
  reason: "timeout",
  message: "Nobody answered in Loxel in time",
};

interface StoredRequest {
  createdAt: number;
  terminalId?: string;
  answer?: { result: BrowserControlResult; at: number };
}

interface BrowserControlRequestsOptions {
  /** The IDs of the terminals the server runs. */
  liveTerminals: () => Iterable<string>;
  /** A terminal allowed control ended: the windows end the grants it holds. */
  onTerminalEnded: (terminalId: string) => void;
  now?: () => number;
}

export class BrowserControlRequests {
  private readonly requests = new Map<string, StoredRequest>();
  /** Terminals answered `allowed`, until they end, with each one's latest HTTP endpoint. */
  private readonly allowedTerminals = new Map<string, string>();
  private readonly now: () => number;

  constructor(private readonly options: BrowserControlRequestsOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Keep a new pending request. Returns its ID, or null, keeping nothing, when too many wait. */
  create(request: { terminalId?: string }): string | null {
    this.expire();
    const pending = [...this.requests.values()].filter((stored) => !stored.answer).length;
    if (pending >= MAX_PENDING) return null;
    const id = crypto.randomUUID();
    this.requests.set(id, {
      createdAt: this.now(),
      ...(request.terminalId ? { terminalId: request.terminalId } : {}),
    });
    return id;
  }

  /** Forget a request no window could be sent. */
  discard(id: string): void {
    this.requests.delete(id);
  }

  /** Whether the request is still waiting, or how it ended; null when unknown or long answered. */
  status(id: string): BrowserControlStatus | null {
    this.expire();
    const stored = this.requests.get(id);
    if (!stored) return null;
    return stored.answer?.result ?? { status: "pending" };
  }

  /** Record the window's answer. Returns false when the request is unknown or already answered. */
  answer(id: string, result: BrowserControlResult): boolean {
    this.expire();
    const stored = this.requests.get(id);
    if (!stored || stored.answer) return false;
    stored.answer = { result, at: this.now() };
    if (result.status === "allowed" && stored.terminalId) {
      this.allowedTerminals.set(stored.terminalId, result.endpoint.http);
      // The terminal may have ended while the user was asked.
      this.sessionsChanged();
    }
    return true;
  }

  /**
   * The HTTP endpoint of the terminal's latest grant, or null when it was never allowed control or
   * has ended. The grant itself may have ended since: its endpoint then answers 404.
   */
  endpointOf(terminalId: string): string | null {
    return this.allowedTerminals.get(terminalId) ?? null;
  }

  /** The terminals changed: end control for the allowed ones that no longer run. */
  sessionsChanged(): void {
    if (this.allowedTerminals.size === 0) return;
    const live = new Set(this.options.liveTerminals());
    for (const terminalId of this.allowedTerminals.keys()) {
      if (live.has(terminalId)) continue;
      this.allowedTerminals.delete(terminalId);
      this.options.onTerminalEnded(terminalId);
    }
  }

  /** Answer the requests pending too long, and drop the answers read long enough ago. */
  private expire(): void {
    const now = this.now();
    for (const [id, stored] of this.requests) {
      if (stored.answer) {
        if (now - stored.answer.at >= RESULT_TTL_MS) this.requests.delete(id);
      } else if (now - stored.createdAt >= PENDING_TTL_MS) {
        stored.answer = { result: TIMED_OUT, at: now };
      }
    }
  }
}
