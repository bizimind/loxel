import { expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ScreenSource } from "@/terminal-host/screen-source";
import { encodeFrame } from "@/terminal-screen/screen-frame";

import type { TerminalLook } from "./terminal-look";
import { TerminalView } from "./terminal-view";

test("lines scrolled to without a connection are asked for again once there is one", () => {
  const terminal = new Terminal({ cols: 20, rows: 4, scrollback: 500, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  source.parse(new TextEncoder().encode("line\r\n".repeat(300)));
  const asked: number[] = [];
  const view = new TerminalView(1, "a", {} as TerminalLook, {
    requestHistory: (first) => asked.push(first),
    changed: () => {},
  });
  const frame = view.receiver.receive(encodeFrame(null, source.capture()), () => {});
  view.applyFrame(frame!, null);
  view.scrollBy(-50);
  const first = asked.splice(0);
  expect(first.length).toBeGreaterThan(0);
  view.scrollBy(-1);
  expect(asked).toEqual([]);
  view.askAgain();
  expect(asked).toEqual(first);
});
