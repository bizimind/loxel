import { describe, expect, test } from "bun:test";

import { addressWith, type ScreenSubscription, subscriptionsIn } from "./screen-protocol";

const URL_BASE = "ws://127.0.0.1:1234/ws/screens";

describe("subscriptions in the address", () => {
  test("come back as they were", () => {
    const subscriptions: ScreenSubscription[] = [
      { channel: 1, id: crypto.randomUUID(), rate: 60, have: 1234 },
      { channel: 2, id: "a~b c&d", rate: 0, have: null },
      { channel: 3, id: "version zero", rate: 30, have: 0 },
    ];
    const { url, included } = addressWith(URL_BASE, subscriptions);
    expect(included).toEqual(subscriptions);
    expect(subscriptionsIn(new URL(url))).toEqual(subscriptions);
  });

  test("leave out what would not fit in a request", () => {
    const many = Array.from({ length: 1000 }, (_, index) => ({
      channel: index + 1,
      id: crypto.randomUUID(),
      rate: 30,
      have: 1_000_000 + index,
    }));
    const { url, included } = addressWith(URL_BASE, many);
    expect(url.length).toBeLessThan(8000);
    expect(subscriptionsIn(new URL(url))).toEqual(included);
  });

  test("that cannot be read are ignored", () => {
    expect(subscriptionsIn(new URL(URL_BASE))).toEqual([]);
    const { url } = addressWith(URL_BASE, [{ channel: 1, id: "a", rate: 1, have: null }]);
    expect(subscriptionsIn(new URL(`${url}!x~1~~b!~~~`))).toHaveLength(1);
  });
});
