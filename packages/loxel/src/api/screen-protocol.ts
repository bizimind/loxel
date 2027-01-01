/**
 * What a window's terminal renderer, a worker, and the server say on a WebSocket of their own
 * (`/ws/screens`), so that screens never pass through the window's main thread. Frames, their acks
 * and pages of history are binary (terminal-screen/screen-frame.ts); the rest is this JSON.
 *
 * The worker numbers its subscriptions itself (`channel`), and binary messages carry that number.
 * See docs/TERMINAL_SCREENS.md.
 */
import { z } from "zod";

import {
  SearchQuerySchema,
  SearchResultSchema,
  TextRangeSchema,
} from "@/terminal-screen/screen-text";

export const SCREENS_SOCKET_PATH = "ws/screens";

const ChannelSchema = z.number().int().positive();
/** Chosen by the asker, and quoted in the answer. */
const RequestSchema = z.number().int().nonnegative();
/** Frames a second at most; 0 pauses the subscription. */
const RateSchema = z.number().nonnegative();
/** The version of the screen the renderer still has, if any. */
const HaveSchema = z.number().int().nullable();

const ScreenSubscriptionSchema = z.object({
  channel: ChannelSchema,
  id: z.string(),
  rate: RateSchema,
  have: HaveSchema,
});
export type ScreenSubscription = z.infer<typeof ScreenSubscriptionSchema>;

export const ScreenClientMessageSchema = z.discriminatedUnion("type", [
  /**
   * Stream terminal `id`. One that does not run yet is streamed once it does, and one whose host
   * streams no screens never is: the terminal's panel learns that from its attach.
   */
  ScreenSubscriptionSchema.extend({ type: z.literal("subscribe") }),
  z.object({ type: z.literal("rate"), channel: ChannelSchema, rate: RateSchema, have: HaveSchema }),
  /** The renderer cannot use the changes it gets: send it a whole screen. */
  z.object({ type: z.literal("restart"), channel: ChannelSchema }),
  z.object({ type: z.literal("unsubscribe"), channel: ChannelSchema }),
  /** Answered with a binary page. */
  z.object({
    type: z.literal("history"),
    channel: ChannelSchema,
    request: RequestSchema,
    first: z.number().int().nonnegative(),
    count: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("search"),
    channel: ChannelSchema,
    request: RequestSchema,
    query: SearchQuerySchema,
  }),
  z.object({
    type: z.literal("text"),
    channel: ChannelSchema,
    request: RequestSchema,
    range: TextRangeSchema,
  }),
  z.object({ type: z.literal("clear"), channel: ChannelSchema }),
]);
export type ScreenClientMessage = z.infer<typeof ScreenClientMessageSchema>;

export const ScreenServerMessageSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("search_result"),
    channel: ChannelSchema,
    request: RequestSchema,
    result: SearchResultSchema,
  }),
  z.object({
    type: z.literal("text_result"),
    channel: ChannelSchema,
    request: RequestSchema,
    text: z.string(),
  }),
]);
export type ScreenServerMessage = z.infer<typeof ScreenServerMessageSchema>;

const SUBSCRIPTIONS_PARAM = "subscribe";
/** As many as fit in a request's first line, which servers bound. */
const MAX_IN_ADDRESS = 100;

/**
 * The address to connect to, with subscriptions that start as soon as the server has the request, so
 * that a connection made again shows the newest screens after one round trip instead of two. Returns
 * the subscriptions that fit.
 */
export function addressWith(
  url: string,
  subscriptions: readonly ScreenSubscription[],
): { url: string; included: ScreenSubscription[] } {
  const included = subscriptions.slice(0, MAX_IN_ADDRESS);
  if (included.length === 0) return { url, included };
  const address = new URL(url);
  const list = included.map(({ channel, rate, have, id }) => [channel, rate, have ?? "", id]);
  address.searchParams.set(SUBSCRIPTIONS_PARAM, list.map((fields) => fields.join("~")).join("!"));
  return { url: address.href, included };
}

/** The subscriptions in the address of a request. */
export function subscriptionsIn(url: URL): ScreenSubscription[] {
  const list = url.searchParams.get(SUBSCRIPTIONS_PARAM);
  if (!list) return [];
  return list.split("!").flatMap((item) => {
    const [channel, rate, have, ...id] = item.split("~");
    const parsed = ScreenSubscriptionSchema.safeParse({
      channel: Number(channel),
      rate: Number(rate),
      have: have ? Number(have) : null,
      id: id.join("~"),
    });
    return parsed.success ? [parsed.data] : [];
  });
}
