import { afterEach, describe, expect, mock, test } from "bun:test";

import { toServerId } from "@/api/worktree-ref";

import {
  type BrowserControlIntent,
  dropBrowserControlIntent,
  hasBrowserControlIntent,
  isBrowserPageControlled,
  isWebContentsControlled,
  onBrowserControlIntentDropped,
  resetBrowserControlStore,
  setBrowserControlIntent,
  setBrowserControlState,
  takeBrowserControlIntent,
} from "./browser-control";

afterEach(resetBrowserControlStore);

const ASK: BrowserControlIntent = {
  kind: "ask",
  server: toServerId("local"),
  requestId: "r1",
  terminalId: "t1",
};
const CONTROL = {
  terminalLabel: "pnpm dev",
  paused: false,
  clientConnected: true,
  refusedConnection: false,
};

describe("browser control intents", () => {
  test("are taken once by their panel", () => {
    setBrowserControlIntent("browser-1", ASK);
    expect(hasBrowserControlIntent("browser-1")).toBe(true);
    expect(takeBrowserControlIntent("browser-1")).toEqual(ASK);
    expect(takeBrowserControlIntent("browser-1")).toBeUndefined();
    expect(hasBrowserControlIntent("browser-1")).toBe(false);
  });

  test("dropped with their panel, are handed to the listeners, once", () => {
    const dropped = mock();
    const off = onBrowserControlIntentDropped(dropped);
    setBrowserControlIntent("browser-1", ASK);
    dropBrowserControlIntent("browser-1");
    dropBrowserControlIntent("browser-1");
    // A taken intent is the panel's to answer for.
    setBrowserControlIntent("browser-2", { kind: "tab", requestId: 3 });
    takeBrowserControlIntent("browser-2");
    dropBrowserControlIntent("browser-2");
    off();
    expect(dropped.mock.calls).toEqual([["browser-1", ASK]]);
  });

  test("keep a waiting page running, as control does", () => {
    expect(isBrowserPageControlled("browser-1", 5)).toBe(false);
    setBrowserControlIntent("browser-1", { kind: "tab", openerWebContentsId: 4 });
    expect(isBrowserPageControlled("browser-1", null)).toBe(true);
    takeBrowserControlIntent("browser-1");
    expect(isBrowserPageControlled("browser-1", 5)).toBe(false);
    setBrowserControlState({ webContentsId: 5, control: CONTROL });
    expect(isBrowserPageControlled("browser-1", 5)).toBe(true);
  });
});

describe("browser control states", () => {
  test("follow what main says, null ending control", () => {
    setBrowserControlState({ webContentsId: 5, control: CONTROL });
    expect(isWebContentsControlled(5)).toBe(true);
    expect(isWebContentsControlled(6)).toBe(false);
    expect(isWebContentsControlled(null)).toBe(false);
    setBrowserControlState({ webContentsId: 5, control: null });
    expect(isWebContentsControlled(5)).toBe(false);
  });
});
