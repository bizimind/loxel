/** `TerminalScreens` over every host a server uses: each subscription stays with its session's host. */
import type { TerminalColors } from "@/terminal-screen/palette";
import { subscriptionOf } from "@/terminal-screen/screen-frame";
import type { SearchQuery, SearchResult, TextRange } from "@/terminal-screen/screen-text";

import type { ScreenSubscribeRequest, TerminalScreens } from "./terminal-host";

/** How many sessions that ended are remembered. */
const MAX_ENDED = 200;

/** A host, as far as its screens go. */
interface ScreenHost {
  readonly screens: TerminalScreens;
}

export class PooledScreens<Host extends ScreenHost> implements TerminalScreens {
  private readonly hosts = new Map<number, Host>();
  /** The hosts of sessions that ended, which keep their screens for a while. The oldest first. */
  private readonly endedIn = new Map<string, Host>();

  constructor(
    /** The host session `id` runs in. */
    private readonly hostOf: (id: string) => Host | undefined,
    /** A subscription to `host` ended. */
    private readonly onUnsubscribed: (host: Host) => void,
  ) {}

  /** Whether `host` still has a subscription, to a session that has ended perhaps. */
  isUsing(host: Host): boolean {
    for (const used of this.hosts.values()) if (used === host) return true;
    return false;
  }

  /** Session `id` ended in `host`. */
  noteEnded(id: string, host: Host): void {
    this.endedIn.delete(id);
    this.endedIn.set(id, host);
    if (this.endedIn.size <= MAX_ENDED) return;
    const [oldest] = this.endedIn.keys();
    this.endedIn.delete(oldest!);
  }

  private find(id: string): Host | undefined {
    return this.hostOf(id) ?? this.endedIn.get(id);
  }

  /** `host` is gone. */
  forget(host: Host): void {
    for (const [id, used] of this.endedIn) if (used === host) this.endedIn.delete(id);
    for (const [subscription, used] of this.hosts) {
      if (used === host) this.hosts.delete(subscription);
    }
  }

  supports(id: string): boolean {
    return this.find(id)?.screens.supports(id) ?? false;
  }

  subscribe(request: ScreenSubscribeRequest): void {
    const host = this.find(request.id);
    if (!host) return;
    this.hosts.set(request.subscription, host);
    host.screens.subscribe(request);
  }

  setRate(subscription: number, rate: number, have: number | null): void {
    this.hosts.get(subscription)?.screens.setRate(subscription, rate, have);
  }

  restart(subscription: number): void {
    this.hosts.get(subscription)?.screens.restart(subscription);
  }

  unsubscribe(subscription: number): void {
    const host = this.hosts.get(subscription);
    if (!host) return;
    this.hosts.delete(subscription);
    host.screens.unsubscribe(subscription);
    this.onUnsubscribed(host);
  }

  ack(message: Uint8Array): void {
    this.hosts.get(subscriptionOf(message))?.screens.ack(message);
  }

  readHistory(subscription: number, request: number, first: number, count: number): void {
    this.hosts.get(subscription)?.screens.readHistory(subscription, request, first, count);
  }

  search(subscription: number, query: SearchQuery): Promise<SearchResult> {
    return (
      this.hosts.get(subscription)?.screens.search(subscription, query) ??
      Promise.resolve({ generation: 0, matches: [] })
    );
  }

  readText(subscription: number, range: TextRange): Promise<string> {
    return (
      this.hosts.get(subscription)?.screens.readText(subscription, range) ?? Promise.resolve("")
    );
  }

  clear(subscription: number): void {
    this.hosts.get(subscription)?.screens.clear(subscription);
  }

  setReplies(id: string, colors: TerminalColors | null): void {
    this.hostOf(id)?.screens.setReplies(id, colors);
  }
}
