import { beforeEach, describe, expect, test } from "bun:test";

import { BROWSER_CONTROL_ANSWER_MS, type BrowserControlResult } from "@/api/browser-control-model";

import { BrowserControlRequests } from "./browser-control-requests";

const ALLOWED: BrowserControlResult = { status: "allowed", page: "lxp_1_abcdefghijklmnop" };
const DENIED: BrowserControlResult = {
  status: "refused",
  reason: "denied",
  message: "The user declined",
};

describe("BrowserControlRequests", () => {
  let now: number;
  let live: Set<string>;
  let ended: string[];
  let requests: BrowserControlRequests;

  beforeEach(() => {
    now = 1_000_000;
    live = new Set(["t1", "t2"]);
    ended = [];
    requests = new BrowserControlRequests({
      liveTerminals: () => live,
      onTerminalEnded: (id) => ended.push(id),
      now: () => now,
    });
  });

  const create = (terminalId?: string): string => {
    const id = requests.create(terminalId ? { terminalId } : {});
    if (!id) throw new Error("Expected a request");
    return id;
  };

  test("a new request is pending until the window answers, then has the answer", () => {
    const id = create();
    expect(requests.status(id)).toEqual({ status: "pending" });
    expect(requests.answer(id, ALLOWED)).toBe(true);
    expect(requests.status(id)).toEqual(ALLOWED);
  });

  test("an unknown or already answered request takes no answer", () => {
    expect(requests.answer("nope", ALLOWED)).toBe(false);
    expect(requests.status("nope")).toBeNull();
    const id = create();
    requests.answer(id, DENIED);
    expect(requests.answer(id, ALLOWED)).toBe(false);
    expect(requests.status(id)).toEqual(DENIED);
  });

  test("a discarded request is forgotten", () => {
    const id = create();
    requests.discard(id);
    expect(requests.status(id)).toBeNull();
  });

  test("an answer is kept a minute for the CLI to read, then dropped", () => {
    const id = create();
    requests.answer(id, DENIED);
    now += 59_999;
    expect(requests.status(id)).toEqual(DENIED);
    now += 1;
    expect(requests.status(id)).toBeNull();
  });

  test("a request nobody answers times out a minute after the window withdraws its bar", () => {
    const id = create();
    now += BROWSER_CONTROL_ANSWER_MS + 59_999;
    expect(requests.status(id)).toEqual({ status: "pending" });
    now += 1;
    expect(requests.status(id)).toEqual({
      status: "refused",
      reason: "timeout",
      message: "Nobody answered in Loxel in time",
    });
    expect(requests.answer(id, ALLOWED)).toBe(false);
    now += 60_000;
    expect(requests.status(id)).toBeNull();
  });

  test("caps the pending requests, while answered ones leave room", () => {
    const ids = Array.from({ length: 100 }, () => create());
    expect(requests.create({})).toBeNull();
    requests.answer(ids[0]!, DENIED);
    expect(requests.create({})).not.toBeNull();
  });

  test("ends control when an allowed terminal's session is gone", () => {
    requests.answer(create("t1"), ALLOWED);
    requests.answer(create("t2"), DENIED);
    requests.sessionsChanged();
    expect(ended).toEqual([]);

    live = new Set(["t2"]);
    requests.sessionsChanged();
    expect(ended).toEqual(["t1"]);
    // Told once: it is forgotten.
    requests.sessionsChanged();
    expect(ended).toEqual(["t1"]);
  });

  test("a terminal refused control is never reported", () => {
    requests.answer(create("t2"), DENIED);
    live = new Set();
    requests.sessionsChanged();
    expect(ended).toEqual([]);
  });

  test("a terminal that ended while the user was asked ends its control at once", () => {
    const id = create("gone");
    requests.answer(id, ALLOWED);
    expect(ended).toEqual(["gone"]);
  });

  test("a later refusal leaves the terminal's control to end with it", () => {
    requests.answer(create("t1"), ALLOWED);
    requests.answer(create("t1"), DENIED);
    live = new Set(["t2"]);
    requests.sessionsChanged();
    expect(ended).toEqual(["t1"]);
  });

  test("a request from outside a terminal is never reported", () => {
    requests.answer(create(), ALLOWED);
    live = new Set();
    requests.sessionsChanged();
    expect(ended).toEqual([]);
  });
});
