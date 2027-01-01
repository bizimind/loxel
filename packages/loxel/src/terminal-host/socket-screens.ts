/** `TerminalScreens` over a host's socket: capability `screens`. */
import type { TerminalColors } from "@/terminal-screen/palette";
import { decodeAck, subscriptionOf } from "@/terminal-screen/screen-frame";
import type { SearchQuery, SearchResult, TextRange } from "@/terminal-screen/screen-text";

import { RESULT_SCHEMAS, type ServerMessage } from "./protocol";
import type { ScreenSubscribeRequest, TerminalScreens } from "./terminal-host";

type ScreenMessage = Extract<ServerMessage, { type: `screen_${string}` }>;
type ScreenCommand = Exclude<ScreenMessage, { requestId: number }>;

/** How many sessions that ended are remembered. */
const MAX_ENDED = 200;

export interface SocketScreensOptions {
  /** Whether the host has the capability, and runs session `id` as far as is known. */
  supports: (id: string) => boolean;
  hasCapability: () => boolean;
  send: (message: ScreenCommand) => void;
  sendBinary: (message: Uint8Array) => void;
  request: <T>(
    type: "screen_search" | "screen_text",
    message: object,
    parse: (value: unknown) => T,
  ) => Promise<T>;
}

export class SocketScreens implements TerminalScreens {
  /** What each subscription asked for last, to ask again of a host whose connection was lost. */
  private readonly subscriptions = new Map<number, ScreenSubscribeRequest>();

  /** What was last said about each session's answers, to say again after a lost connection. */
  private readonly replies = new Map<string, TerminalColors | null>();

  /** Sessions that ended lately, the oldest first. */
  private readonly ended = new Set<string>();

  constructor(private readonly options: SocketScreensOptions) {}

  supports(id: string): boolean {
    return this.options.supports(id) || (this.ended.has(id) && this.options.hasCapability());
  }

  /**
   * Session `id` ended. Its host keeps its screen for a while for a renderer that reconnects, and
   * ignores a subscription to one it no longer has.
   */
  noteEnded(id: string): void {
    this.replies.delete(id);
    this.ended.delete(id);
    this.ended.add(id);
    if (this.ended.size <= MAX_ENDED) return;
    const [oldest] = this.ended;
    this.ended.delete(oldest!);
  }

  /** Session `id` was destroyed. */
  forget(id: string): void {
    this.replies.delete(id);
  }

  subscribe(request: ScreenSubscribeRequest): void {
    // A host without the capability must not be sent its messages.
    if (!this.supports(request.id)) return;
    this.subscriptions.set(request.subscription, { ...request });
    this.options.send({ type: "screen_subscribe", request });
  }

  setRate(subscription: number, rate: number, have: number | null): void {
    const known = this.subscriptions.get(subscription);
    if (!known) return;
    known.rate = rate;
    known.have = have;
    this.options.send({ type: "screen_rate", subscription, rate, have });
  }

  restart(subscription: number): void {
    if (!this.subscriptions.has(subscription)) return;
    this.options.send({ type: "screen_restart", subscription });
  }

  unsubscribe(subscription: number): void {
    if (!this.subscriptions.delete(subscription)) return;
    this.options.send({ type: "screen_unsubscribe", subscription });
  }

  ack(message: Uint8Array): void {
    const known = this.subscriptions.get(subscriptionOf(message));
    if (!known) return;
    known.have = decodeAck(message);
    this.options.sendBinary(message);
  }

  readHistory(subscription: number, request: number, first: number, count: number): void {
    if (!this.subscriptions.has(subscription)) return;
    this.options.send({ type: "screen_history", subscription, request, first, count });
  }

  search(subscription: number, query: SearchQuery): Promise<SearchResult> {
    return this.options.request("screen_search", { subscription, query }, (value) =>
      RESULT_SCHEMAS.screen_search.parse(value),
    );
  }

  readText(subscription: number, range: TextRange): Promise<string> {
    return this.options.request("screen_text", { subscription, range }, (value) =>
      RESULT_SCHEMAS.screen_text.parse(value),
    );
  }

  clear(subscription: number): void {
    if (!this.subscriptions.has(subscription)) return;
    this.options.send({ type: "screen_clear", subscription });
  }

  setReplies(id: string, colors: TerminalColors | null): void {
    if (!this.supports(id)) return;
    this.replies.set(id, colors);
    this.options.send({ type: "screen_replies", id, colors });
  }

  /**
   * What brings back the subscriptions, which the host dropped with the connection, and tells it
   * what it missed about its answers.
   */
  restoring(): ScreenCommand[] {
    return [
      ...[...this.replies].map(([id, colors]) => ({ type: "screen_replies" as const, id, colors })),
      ...[...this.subscriptions.values()].map((request) => ({
        type: "screen_subscribe" as const,
        request,
      })),
    ];
  }

  /** The host is gone, and its subscriptions with it. */
  forgetAll(): void {
    this.subscriptions.clear();
    this.replies.clear();
    this.ended.clear();
  }
}
