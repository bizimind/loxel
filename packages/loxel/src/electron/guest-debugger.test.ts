import { describe, expect, test } from "bun:test";

import type { WebContents } from "electron";

import {
  acquireDebugger,
  detachingDebugger,
  holdsDebugger,
  releaseDebugger,
  resetDebugger,
} from "./guest-debugger";

/** A guest whose debugger, like Electron's, emits `detach` synchronously on `detach()`. */
function fakeGuest() {
  let attached = false;
  const seen: { detachingHere: boolean }[] = [];
  const guest = {
    isDestroyed: () => false,
    debugger: {
      isAttached: () => attached,
      attach: () => {
        if (attached) throw new Error("Debugger is already attached to the target");
        attached = true;
      },
      detach: () => {
        attached = false;
        seen.push({ detachingHere: detachingDebugger(guest) });
      },
    },
  } as unknown as WebContents;
  return { guest, seen, attached: () => attached };
}

describe("guest debugger", () => {
  test("stays attached until its last user lets go", () => {
    const { guest, attached } = fakeGuest();
    acquireDebugger(guest, "freeze");
    acquireDebugger(guest, "control");
    releaseDebugger(guest, "freeze");
    expect(attached()).toBe(true);
    expect(holdsDebugger(guest, "control")).toBe(true);
    releaseDebugger(guest, "control");
    expect(attached()).toBe(false);
  });

  test("marks its own detaches, which Electron reports like Chromium's", () => {
    const { guest, seen, attached } = fakeGuest();
    acquireDebugger(guest, "control");
    resetDebugger(guest);
    expect(attached()).toBe(true);
    releaseDebugger(guest, "control");
    expect(seen).toEqual([{ detachingHere: true }, { detachingHere: true }]);
    expect(detachingDebugger(guest)).toBe(false);
  });
});
