/**
 * Passes screens between the windows' render workers and the terminal hosts: each worker has a
 * WebSocket of its own (api/screen-protocol.ts), and each of its channels is one subscription in a
 * host (`TerminalScreens`). Frames go through as they are but for their number, unread.
 */
import {
  type ScreenClientMessage,
  ScreenClientMessageSchema,
  type ScreenServerMessage,
  type ScreenSubscription,
} from "@/api/screen-protocol";
import type { TerminalScreens } from "@/terminal-host";
import {
  addressTo,
  SCREEN_HEADER_SIZE,
  SCREEN_MSG,
  subscriptionOf,
} from "@/terminal-screen/screen-frame";

import { logger } from "./logger";

const log = logger.child("terminal");

/** One worker's socket. */
export interface ScreenPeer {
  send(data: string | Uint8Array): void;
}

interface Channel {
  peer: ScreenPeer;
  channel: number;
  subscription: number;
  id: string;
  /** What to subscribe with, until the session runs; null once subscribed. */
  waiting: { rate: number; have: number | null } | null;
  /** What the worker asked for meanwhile. */
  held: ChannelMessage[];
}

type ChannelMessage = Exclude<ScreenClientMessage, { type: "subscribe" }>;
/** Requests held for a channel that waits at most; a worker has few out at a time. */
const MAX_HELD = 100;

interface PeerState {
  /** Names the worker to the hosts. */
  link: number;
  channels: Map<number, Channel>;
}

export interface ScreenRelayOptions {
  screens: TerminalScreens;
  /** Whether terminal `id`'s host streams screens, once it runs; null while there is none. */
  streamsScreens: (id: string) => Promise<boolean | null>;
}

export class ScreenRelay {
  private readonly peers = new Map<ScreenPeer, PeerState>();
  private readonly subscriptions = new Map<number, Channel>();
  private lastLink = 0;
  private lastSubscription = 0;

  constructor(private readonly options: ScreenRelayOptions) {}

  /** A worker connected, asking for `subscriptions` with its request. */
  open(peer: ScreenPeer, subscriptions: readonly ScreenSubscription[] = []): void {
    const state: PeerState = { link: ++this.lastLink, channels: new Map() };
    this.peers.set(peer, state);
    for (const subscription of subscriptions) this.subscribe(peer, state, subscription);
  }

  close(peer: ScreenPeer): void {
    const state = this.peers.get(peer);
    if (!state) return;
    for (const channel of state.channels.values()) this.unsubscribe(state, channel);
    this.peers.delete(peer);
  }

  /** A binary message from a worker: an ack. */
  receiveBinary(peer: ScreenPeer, message: Uint8Array): void {
    if (message[0] !== SCREEN_MSG.ack || message.byteLength <= SCREEN_HEADER_SIZE) return;
    const channel = this.peers.get(peer)?.channels.get(subscriptionOf(message));
    if (!channel || channel.waiting) return;
    addressTo(message, channel.subscription);
    this.options.screens.ack(message);
  }

  receive(peer: ScreenPeer, value: unknown): void {
    const state = this.peers.get(peer);
    if (!state) return;
    const parsed = ScreenClientMessageSchema.safeParse(value);
    if (!parsed.success) {
      log.warn("Ignoring a message about screens that cannot be read", { error: parsed.error });
      return;
    }
    const message = parsed.data;
    if (message.type === "subscribe") {
      this.subscribe(peer, state, message);
      return;
    }
    const channel = state.channels.get(message.channel);
    if (channel) this.handle(state, channel, message);
  }

  /** A frame or a page of history from a host, for the worker that subscribed to it. */
  forward(message: Uint8Array): void {
    const target = this.subscriptions.get(subscriptionOf(message));
    // Still on its way when the worker unsubscribed or left.
    if (!target) return;
    addressTo(message, target.channel);
    target.peer.send(message);
  }

  /** Sessions started: some may be ones a worker waits for. */
  sessionsChanged(): void {
    for (const channel of this.subscriptions.values()) {
      if (channel.waiting) void this.startWhenRunning(channel);
    }
  }

  private subscribe(
    peer: ScreenPeer,
    state: PeerState,
    { channel: number, id, rate, have }: ScreenSubscription,
  ): void {
    const earlier = state.channels.get(number);
    if (earlier) this.unsubscribe(state, earlier);
    const channel: Channel = {
      peer,
      channel: number,
      subscription: ++this.lastSubscription,
      id,
      waiting: { rate, have },
      held: [],
    };
    state.channels.set(number, channel);
    this.subscriptions.set(channel.subscription, channel);
    // A terminal shown again is there already: no reason to wait a turn.
    if (this.options.screens.supports(id)) this.start(channel);
    else void this.startWhenRunning(channel);
  }

  private async startWhenRunning(channel: Channel): Promise<void> {
    const isStreamed = await this.options.streamsScreens(channel.id).catch(() => null);
    if (isStreamed) this.start(channel);
  }

  private start(channel: Channel): void {
    const { peer, subscription, id, waiting } = channel;
    const state = this.peers.get(peer);
    if (!waiting || !state || this.subscriptions.get(subscription) !== channel) return;
    channel.waiting = null;
    this.options.screens.subscribe({ id, subscription, link: state.link, ...waiting });
    for (const message of channel.held.splice(0)) this.handle(state, channel, message);
  }

  private unsubscribe(state: PeerState, channel: Channel): void {
    state.channels.delete(channel.channel);
    this.subscriptions.delete(channel.subscription);
    if (!channel.waiting) this.options.screens.unsubscribe(channel.subscription);
  }

  private handle(state: PeerState, target: Channel, message: ChannelMessage): void {
    const { screens } = this.options;
    const { peer, channel, subscription } = target;
    if (message.type === "unsubscribe") {
      this.unsubscribe(state, target);
      return;
    }
    if (target.waiting) {
      if (message.type === "rate") target.waiting = { rate: message.rate, have: message.have };
      else if (message.type !== "restart" && target.held.length < MAX_HELD) {
        target.held.push(message);
      }
      return;
    }
    const answer = (reply: ScreenServerMessage) => {
      if (this.subscriptions.get(subscription) === target) peer.send(JSON.stringify(reply));
    };
    const failed = (error: unknown) => {
      log.warn(`Could not ${message.type} terminal ${target.id.slice(0, 8)}`, { error });
    };
    switch (message.type) {
      case "rate":
        screens.setRate(subscription, message.rate, message.have);
        return;
      case "restart":
        log.warn(`The renderer of terminal ${target.id.slice(0, 8)} needs its whole screen again`);
        screens.restart(subscription);
        return;
      case "history":
        screens.readHistory(subscription, message.request, message.first, message.count);
        return;
      case "search":
        screens.search(subscription, message.query).then((result) => {
          answer({ type: "search_result", channel, request: message.request, result });
        }, failed);
        return;
      case "text":
        screens.readText(subscription, message.range).then((text) => {
          answer({ type: "text_result", channel, request: message.request, text });
        }, failed);
        return;
      case "clear":
        screens.clear(subscription);
        return;
      default:
        message satisfies never;
    }
  }
}
