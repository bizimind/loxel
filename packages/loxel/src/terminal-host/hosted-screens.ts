/** The screen subscriptions of an in-process host's sessions: see `TerminalScreens`. */
import type { TerminalColors } from "@/terminal-screen/palette";
import {
  addressTo,
  decodeAck,
  encodeHistoryPage,
  subscriptionOf,
} from "@/terminal-screen/screen-frame";
import type { SearchQuery, SearchResult, TextRange } from "@/terminal-screen/screen-text";

import { ScreenLink } from "./screen-stream";
import type { ScreenSubscribeRequest, TerminalScreenEvent, TerminalScreens } from "./terminal-host";
import type { TerminalSession } from "./terminal-session";

/** Lines sent for one request at most. */
const MAX_PAGE_LINES = 2000;

export interface HostedScreensOptions {
  /** The session `id`, running or kept after it ended. */
  find: (id: string) => TerminalSession | null;
  emit: (event: TerminalScreenEvent) => void;
  /** Nobody is subscribed to `session` any more. */
  onUnwatched: (session: TerminalSession) => void;
}

export class HostedScreens implements TerminalScreens {
  private readonly sessions = new Map<number, TerminalSession>();
  /** The ways to renderers, each for as long as it has a subscription. */
  private readonly links = new Map<number, { link: ScreenLink; subscriptions: Set<number> }>();

  constructor(private readonly options: HostedScreensOptions) {}

  supports(id: string): boolean {
    return this.options.find(id) !== null;
  }

  subscribe({ id, subscription, link, rate, have }: ScreenSubscribeRequest): void {
    const session = this.options.find(id);
    if (!session) return;
    this.unsubscribe(subscription);
    this.sessions.set(subscription, session);
    let way = this.links.get(link);
    if (!way) this.links.set(link, (way = { link: new ScreenLink(), subscriptions: new Set() }));
    way.subscriptions.add(subscription);
    if (rate > 0) session.parsePending();
    session.screens.subscribe(subscription, way.link, rate, have);
  }

  setRate(subscription: number, rate: number, have: number | null): void {
    const session = this.sessions.get(subscription);
    if (rate > 0 && session && !session.screens.isWatched) session.parsePending();
    session?.screens.setRate(subscription, rate, have);
  }

  restart(subscription: number): void {
    this.sessions.get(subscription)?.screens.restart(subscription);
  }

  unsubscribe(subscription: number): void {
    const session = this.sessions.get(subscription);
    if (!session) return;
    this.sessions.delete(subscription);
    session.screens.unsubscribe(subscription);
    for (const [link, { subscriptions }] of this.links) {
      if (subscriptions.delete(subscription) && subscriptions.size === 0) this.links.delete(link);
    }
    if (!session.screens.hasSubscribers) this.options.onUnwatched(session);
  }

  unsubscribeAll(): void {
    for (const subscription of [...this.sessions.keys()]) this.unsubscribe(subscription);
  }

  ack(message: Uint8Array): void {
    const subscription = subscriptionOf(message);
    this.sessions.get(subscription)?.screens.ack(subscription, decodeAck(message));
  }

  readHistory(subscription: number, request: number, first: number, count: number): void {
    const session = this.sessions.get(subscription);
    if (!session) return;
    const page = session.source.readLines(first, Math.min(count, MAX_PAGE_LINES));
    const { generation, first: historyStart } = session.source.lines;
    const message = encodeHistoryPage({ request, generation, historyStart, ...page }, session.cols);
    addressTo(message, subscription);
    this.options.emit({ type: "screen", message });
  }

  search(subscription: number, query: SearchQuery): Promise<SearchResult> {
    const session = this.sessions.get(subscription);
    if (!session) return Promise.resolve({ generation: 0, matches: [] });
    session.parsePending();
    return session.source.search(query, () => Bun.sleep(0));
  }

  readText(subscription: number, range: TextRange): Promise<string> {
    const session = this.sessions.get(subscription);
    if (!session) return Promise.resolve("");
    session.parsePending();
    return session.source.readText(range, () => Bun.sleep(0));
  }

  clear(subscription: number): void {
    this.sessions.get(subscription)?.clear();
  }

  setReplies(id: string, colors: TerminalColors | null): void {
    this.options.find(id)?.setReplies(colors);
  }
}
