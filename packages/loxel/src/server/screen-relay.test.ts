import { describe, expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ScreenSource } from "@/terminal-host/screen-source";
import type { ScreenSubscribeRequest, TerminalScreens } from "@/terminal-host/terminal-host";
import { encodeAck, encodeFrame, subscriptionOf } from "@/terminal-screen/screen-frame";
import { until } from "@/test/until";

import { ScreenRelay } from "./screen-relay";

function createRelay() {
  const calls: unknown[][] = [];
  const subscribed: ScreenSubscribeRequest[] = [];
  const running = new Set<string>();
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push([name, ...args]);
  const screens: TerminalScreens = {
    supports: (id) => running.has(id),
    subscribe: (request) => void subscribed.push(request),
    setRate: record("rate"),
    restart: record("restart"),
    unsubscribe: record("unsubscribe"),
    ack: (message) => void calls.push(["ack", subscriptionOf(message)]),
    readHistory: record("history"),
    search: () => Promise.resolve({ generation: 3, matches: [] }),
    readText: () => Promise.resolve("copied"),
    clear: record("clear"),
    setReplies: record("replies"),
  };
  const relay = new ScreenRelay({
    screens,
    streamsScreens: (id) => Promise.resolve(running.has(id) ? true : null),
  });
  const peer = () => {
    const sent: (string | Uint8Array)[] = [];
    const socket = { send: (data: string | Uint8Array) => void sent.push(data) };
    relay.open(socket);
    return { socket, sent };
  };
  return { relay, calls, subscribed, running, peer };
}

const frame = () => {
  const terminal = new Terminal({ cols: 10, rows: 2, allowProposedApi: true });
  return encodeFrame(null, new ScreenSource(terminal, () => {}).capture());
};

describe("ScreenRelay", () => {
  test("keeps what a worker asks of a terminal that does not run yet", async () => {
    const { relay, calls, running, peer } = createRelay();
    const { socket } = peer();
    relay.receive(socket, { type: "subscribe", channel: 1, id: "a", rate: 60, have: null });
    relay.receive(socket, { type: "history", channel: 1, request: 5, first: 100, count: 100 });
    expect(calls).toEqual([]);
    running.add("a");
    relay.sessionsChanged();
    await until(() => calls.length > 0);
    expect(calls).toEqual([["history", expect.any(Number), 5, 100, 100]]);
  });

  test("starts what a worker asked for with its request, and knows its channels", () => {
    const { relay, calls, subscribed, running } = createRelay();
    running.add("a");
    const sent: (string | Uint8Array)[] = [];
    const socket = { send: (data: string | Uint8Array) => void sent.push(data) };
    relay.open(socket, [
      { channel: 4, id: "a", rate: 60, have: 9 },
      { channel: 5, id: "not running", rate: 30, have: null },
    ]);
    expect(subscribed.map(({ id, rate, have }) => [id, rate, have])).toEqual([["a", 60, 9]]);
    relay.receive(socket, { type: "unsubscribe", channel: 4 });
    expect(calls).toEqual([["unsubscribe", subscribed[0]!.subscription]]);
  });

  test("two workers use the same channel number without mixing their terminals", () => {
    const { relay, calls, subscribed, running, peer } = createRelay();
    running.add("a").add("b");
    const [first, second] = [peer(), peer()];
    relay.receive(first.socket, { type: "subscribe", channel: 1, id: "a", rate: 60, have: null });
    relay.receive(second.socket, { type: "subscribe", channel: 1, id: "b", rate: 30, have: 12 });
    expect(subscribed.map(({ id, rate, have }) => [id, rate, have])).toEqual([
      ["a", 60, null],
      ["b", 30, 12],
    ]);
    expect(subscribed[0]!.link).not.toBe(subscribed[1]!.link);

    const message = frame();
    new DataView(message.buffer).setUint32(1, subscribed[1]!.subscription);
    relay.forward(message);
    expect(first.sent).toHaveLength(0);
    expect(subscriptionOf(second.sent[0] as Uint8Array)).toBe(1);

    relay.receiveBinary(second.socket, encodeAck(1, 13));
    expect(calls).toEqual([["ack", subscribed[1]!.subscription]]);
  });

  test("a terminal that does not run yet is subscribed once it does, at the latest rate", async () => {
    const { relay, subscribed, running, peer } = createRelay();
    const { socket } = peer();
    relay.receive(socket, { type: "subscribe", channel: 4, id: "late", rate: 60, have: null });
    relay.receive(socket, { type: "rate", channel: 4, rate: 0, have: null });
    relay.sessionsChanged();
    await Promise.resolve();
    expect(subscribed).toHaveLength(0);
    running.add("late");
    relay.sessionsChanged();
    await new Promise((resolve) => {
      queueMicrotask(() => queueMicrotask(() => resolve(undefined)));
    });
    expect(subscribed).toMatchObject([{ id: "late", rate: 0 }]);
  });

  test("a worker that leaves takes its subscriptions back, and gets nothing more", () => {
    const { relay, calls, subscribed, running, peer } = createRelay();
    running.add("a");
    const { socket, sent } = peer();
    relay.receive(socket, { type: "subscribe", channel: 1, id: "a", rate: 60, have: null });
    const message = frame();
    new DataView(message.buffer).setUint32(1, subscribed[0]!.subscription);
    relay.close(socket);
    relay.forward(message);
    expect(sent).toHaveLength(0);
    expect(calls).toEqual([["unsubscribe", subscribed[0]!.subscription]]);
  });

  test("answers quote the request, and unreadable messages are ignored", async () => {
    const { relay, running, peer } = createRelay();
    running.add("a");
    const { socket, sent } = peer();
    relay.receive(socket, { type: "subscribe", channel: 9, id: "a", rate: 60, have: null });
    relay.receive(socket, { type: "nonsense" });
    relay.receive(socket, { type: "rate", channel: "9" });
    const query = { text: "x", isCaseSensitive: false };
    relay.receive(socket, { type: "search", channel: 9, request: 7, query });
    const range = { start: { line: 0, column: 0 }, end: { line: 0, column: 1 }, isBlock: false };
    relay.receive(socket, { type: "text", channel: 9, request: 8, range });
    await Promise.resolve();
    expect(sent.map((text) => JSON.parse(String(text)))).toEqual([
      { type: "search_result", channel: 9, request: 7, result: { generation: 3, matches: [] } },
      { type: "text_result", channel: 9, request: 8, text: "copied" },
    ]);
  });
});
