/**
 * Correctness tests C5 (multi-window fan-out, tier transitions, hide/show storms, E9 scaling)
 * and B2 (0 bytes sent to renderer for long-hidden sessions at 1,000 open / 100 busy).
 */
import { describe, expect, test } from "bun:test";

import {
  type ScreenGridState,
  type SubscriptionTier,
  applyScreenFrame,
  createScreenGrid,
  decodeScreenFrame,
  encodeScreenFrame,
} from "@/api/terminal-screen-protocol";

import {
  type ScreenViewerSink,
  TerminalScreenFanout,
  measureLongHiddenBytes,
} from "./terminal-screen-fanout";

const TERM_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function makeSnapshotFrame(rev: number, text: string): Uint8Array {
  const grid = createScreenGrid(40, 10);
  grid.rev = rev;
  for (let i = 0; i < text.length && i < 40; i++) {
    grid.lines[0]!.chars[i] = text[i]!;
  }
  return encodeScreenFrame({
    terminalId: TERM_ID,
    rev,
    baseRev: 0,
    grid,
    styleStartIndex: 1,
    dirtyRows: [0],
    includeChecksum: true,
  });
}

describe("TerminalScreenFanout (B2, C5, E9)", () => {
  test("B2: 1,000 sessions open with 100 busy in long_hidden tier send strictly 0 bytes", async () => {
    const bytes = await measureLongHiddenBytes({
      totalSessions: 1000,
      busySessions: 100,
      framesPerBusy: 30,
    });
    expect(bytes).toBe(0);
  });

  test("host subscription follows highest tier across windows and drops to long_hidden when all hide", () => {
    const hostCalls: { id: string; tier: SubscriptionTier; maxFps?: number }[] = [];
    const fanout = new TerminalScreenFanout({
      subscribeScreen: (id, tier, maxFps) => hostCalls.push({ id, tier, maxFps }),
      ackScreen: () => {},
      resyncScreen: () => {},
    });

    const w1: ScreenViewerSink = { id: "win-1", sendBinary: () => {}, sendJson: () => {} };
    const w2: ScreenViewerSink = { id: "win-2", sendBinary: () => {}, sendJson: () => {} };

    fanout.subscribe(TERM_ID, w1, "focused", 60);
    expect(hostCalls.at(-1)).toEqual({ id: TERM_ID, tier: "focused", maxFps: 60 });

    fanout.subscribe(TERM_ID, w2, "visible", 15);
    // Still focused because w1 is focused
    expect(hostCalls.at(-1)).toEqual({ id: TERM_ID, tier: "focused", maxFps: 60 });

    // w1 hides -> host drops to visible 15fps for w2
    fanout.subscribe(TERM_ID, w1, "long_hidden", 0);
    expect(hostCalls.at(-1)).toEqual({ id: TERM_ID, tier: "visible", maxFps: 15 });

    // w2 also hides -> host stops streaming (long_hidden, 0 fps)
    fanout.subscribe(TERM_ID, w2, "long_hidden", 0);
    expect(hostCalls.at(-1)).toEqual({ id: TERM_ID, tier: "long_hidden", maxFps: 0 });
  });

  test("C5/E9: two windows on one session with different tiers receive accurate screens and slow window never stalls fast window", async () => {
    const hostAcks: number[] = [];
    const fanout = new TerminalScreenFanout({
      subscribeScreen: () => {},
      ackScreen: (_id, rev) => hostAcks.push(rev),
      resyncScreen: () => {},
    });

    const w1Grid: ScreenGridState = createScreenGrid(40, 10);
    const w2Grid: ScreenGridState = createScreenGrid(40, 10);
    let w1Frames = 0;
    let w2Frames = 0;

    const w1: ScreenViewerSink = {
      id: "fast-win",
      sendBinary: (frame) => {
        const d = decodeScreenFrame(frame);
        expect(applyScreenFrame(w1Grid, d).applied).toBe(true);
        w1Frames++;
        fanout.ack(TERM_ID, "fast-win", d.rev);
      },
      sendJson: () => {},
    };
    let onW2Frame: (() => void) | null = null;
    const w2: ScreenViewerSink = {
      id: "slow-win",
      sendBinary: (frame) => {
        const d = decodeScreenFrame(frame);
        expect(applyScreenFrame(w2Grid, d).applied).toBe(true);
        w2Frames++;
        onW2Frame?.();
        // Slow window does NOT ack immediately!
      },
      sendJson: () => {},
    };

    fanout.subscribe(TERM_ID, w1, "focused", 1000);
    fanout.subscribe(TERM_ID, w2, "visible", 1000);

    // Emit 3 frames from host
    fanout.onHostScreenFrame(TERM_ID, makeSnapshotFrame(1, "FRAME_ONE"));
    fanout.onHostScreenFrame(TERM_ID, makeSnapshotFrame(2, "FRAME_TWO"));
    fanout.onHostScreenFrame(TERM_ID, makeSnapshotFrame(3, "FRAME_THREE"));

    // Host was acked for all 3 frames immediately despite slow-win not acking
    expect(hostAcks).toEqual([1, 2, 3]);
    expect(w1Frames).toBeGreaterThanOrEqual(1);
    expect(w2Frames).toBe(1); // State-sync: slow-win only got 1 in-flight frame, zero backlog!
    expect(w2Grid.lines[0]!.chars.slice(0, 9).join("")).toBe("FRAME_ONE");

    // Once slow-win acks rev 1, wait deterministically for its next delivered frame (FRAME_THREE)
    const nextFrameDelivered = new Promise<void>((resolve) => {
      onW2Frame = resolve;
    });
    fanout.ack(TERM_ID, "slow-win", w2Grid.rev);
    await nextFrameDelivered;
    expect(w2Grid.lines[0]!.chars.slice(0, 11).join("")).toBe("FRAME_THREE");
  });

  test("C5: hide/show storms leave no stuck or leaked subscriptions", () => {
    let lastTier: SubscriptionTier = "long_hidden";
    const getLastTier = (): SubscriptionTier => lastTier;
    const fanout = new TerminalScreenFanout({
      subscribeScreen: (_id, tier) => {
        lastTier = tier;
      },
      ackScreen: () => {},
      resyncScreen: () => {},
    });
    const w: ScreenViewerSink = { id: "win", sendBinary: () => {}, sendJson: () => {} };

    for (let i = 0; i < 200; i++) {
      fanout.subscribe(TERM_ID, w, i % 2 === 0 ? "focused" : "long_hidden");
    }
    expect(getLastTier()).toBe("long_hidden");
    fanout.subscribe(TERM_ID, w, "focused");
    expect(getLastTier()).toBe("focused");
    fanout.unsubscribeAll("win");
    expect(getLastTier()).toBe("long_hidden");
    expect(fanout.hasViewers(TERM_ID)).toBe(false);
  });
});
