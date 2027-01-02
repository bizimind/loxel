import { describe, expect, test } from "bun:test";

import type { TerminalColors } from "@/terminal-screen/palette";

import { SocketScreens } from "./socket-screens";

const COLORS: TerminalColors = { foreground: 1, background: 2, cursor: 3, ansi: Array(16).fill(0) };

function createScreens() {
  const sent: unknown[] = [];
  const screens = new SocketScreens({
    supports: () => true,
    hasCapability: () => true,
    send: (message) => sent.push(message),
    sendBinary: () => {},
    request: () => Promise.reject(new Error("unused")),
  });
  return { screens, sent };
}

describe("SocketScreens after a lost connection", () => {
  test("says again who answers each program, and then what is subscribed to", () => {
    const { screens } = createScreens();
    const request = { id: "a", subscription: 1, link: 1, rate: 60, have: null };
    screens.subscribe(request);
    screens.setReplies("a", null);
    screens.setReplies("a", COLORS);
    screens.setReplies("b", null);
    expect(screens.restoring()).toEqual([
      { type: "screen_replies", id: "a", colors: COLORS },
      { type: "screen_replies", id: "b", colors: null },
      { type: "screen_subscribe", request },
    ]);
  });

  test("says nothing of sessions that ended or were destroyed", () => {
    const { screens } = createScreens();
    for (const id of ["a", "b"]) screens.setReplies(id, COLORS);
    screens.noteEnded("a");
    screens.forget("b");
    expect(screens.restoring()).toEqual([]);
  });
});
