/**
 * Streams a session's screen to its subscribers. Each gets the change from the last screen it was
 * sent to the newest one, at its own rate, so output faster than that costs nothing more, and a
 * subscriber whose link falls behind gets fewer frames, never old ones. See docs/TERMINAL_SCREENS.md.
 */
import { addressTo, encodeFrame } from "@/terminal-screen/screen-frame";

import type { CapturedRow, CapturedScreen, ScreenSource } from "./screen-source";

/** Time and timers, replaced in tests. */
export interface StreamClock {
  now(): number;
  /** Call `run` after `ms`; returns what cancels it. */
  after(ms: number, run: () => void): () => void;
}

export const REAL_CLOCK: StreamClock = {
  now: () => performance.now(),
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/**
 * A program writes a frame in several pieces. A frame goes out once it has been quiet for this
 * long, or has kept writing for `MAX_SETTLE_MS`, so that few are sent half drawn.
 */
const QUIET_MS = 1;
const MAX_SETTLE_MS = 4;
/** The longest a program can hold its screen back with synchronized output, as in xterm.js. */
const MAX_HOLD_MS = 1000;
/**
 * For this long after a resize a program may clear the screen and draw it again with a pause
 * between, which nobody is to see. The renderer shows what it has at the new size meanwhile.
 */
const MAX_REDRAW_MS = 150;
/** It is drawn once it is about as full as it was, and has been quiet for this long. */
const REDRAWN_SHARE = 0.75;
const REDRAW_QUIET_MS = 4;
/**
 * Frames sent ahead of a subscriber's rate, so that the last change of a burst does not wait for
 * its turn: at most this many, one more each `BONUS_REFILL_MS`, and never closer than `MIN_GAP_MS`.
 */
const MAX_BONUS = 3;
const BONUS_REFILL_MS = 100;
const MIN_GAP_MS = 4;
/** How long a subscriber with nothing to show yet waits for a frame being drawn to be finished. */
const NEWCOMER_HOLD_MS = 8;
/** The round trip assumed until the first answer. */
const UNKNOWN_ROUND_TRIP_MS = 250;
/** Every how many frames one carries a checksum of the whole screen. */
const CHECKSUM_EVERY = 60;
/** How long screens stay known after their subscriber left, for one that reconnects. */
const KEEP_SCREENS_MS = 30_000;

/** How long a measured distance is trusted. */
const DISTANCE_IS_FRESH_MS = 10_000;
/** How much longer than a confirmed distance one measured among other frames may be. */
const MAX_DRIFT = 2;

/**
 * The round trip to one renderer, shared by its subscriptions and learned from their acks. It is the
 * distance, plus what frames waited in a queue where the link is slower than they come. Only the
 * distance may allow more of them in flight, or the queue would feed itself.
 */
export class ScreenLink {
  /** The least round trip lately, and when it was measured. */
  private distance: { ms: number; at: number } | null = null;
  /** The last distance a frame measured that nothing was ahead of. */
  private confirmedMs = Infinity;
  /** Later round trips, each less than all after it: one takes over when the least gets old. */
  private later: { ms: number; at: number }[] = [];
  private smoothed = 0;
  private variation = 0;

  /** An answer came after `ms`, to a frame sent with nothing else in flight (`isAlone`) or not. */
  sample(at: number, ms: number, isAlone: boolean): void {
    if (!this.distance) {
      this.smoothed = ms;
      this.variation = ms / 2;
    } else {
      // As TCP estimates its own round trip (RFC 6298).
      this.variation += (Math.abs(ms - this.smoothed) - this.variation) / 4;
      this.smoothed += (ms - this.smoothed) / 8;
    }
    if (isAlone) this.confirmedMs = ms;
    if (isAlone || ms <= (this.distance?.ms ?? Infinity)) {
      this.distance = { ms, at };
      this.later = [];
      return;
    }
    while (this.later.length && this.later.at(-1)!.ms >= ms) this.later.pop();
    this.later.push({ ms, at });
  }

  /**
   * Frames in flight before a subscriber must answer: enough to fill the link, and little more. One
   * when the distance may have changed, so that the link drains and the next frame measures it.
   */
  flightLimit(now: number, intervalMs: number): number {
    if (!this.distance) return 3 + Math.ceil(UNKNOWN_ROUND_TRIP_MS / intervalMs);
    if (now - this.distance.at > DISTANCE_IS_FRESH_MS) {
      this.later = this.later.filter(({ at }) => now - at <= DISTANCE_IS_FRESH_MS);
      const next = this.later[0];
      if (!next || next.ms > this.confirmedMs * MAX_DRIFT) return 1;
      this.later.shift();
      this.distance = next;
    }
    const { ms } = this.distance;
    const usual = this.smoothed + this.variation * 2;
    return 3 + Math.ceil(Math.min(Math.max(ms * 2, usual), ms * 3) / intervalMs);
  }
}

interface Subscriber {
  link: ScreenLink;
  /** Frames a second at most; 0 sends nothing. */
  rate: number;
  /** The screen the renderer has once everything sent has arrived; null when it needs a whole one. */
  base: CapturedScreen | null;
  inFlight: { screen: CapturedScreen; sentAt: number; isAlone: boolean }[];
  /** Whether its next frame waits for an answer to the last ones. */
  isHeldBack: boolean;
  /** The time between answers while frames wait for them: how fast the link is. 0 while none do. */
  paceMs: number;
  answeredAt: number;
  /** The newest screen the renderer said it has. */
  acked: CapturedScreen | null;
  /** When the next frame is due by the rate. */
  dueAt: number;
  lastSentAt: number;
  /** When it started waiting for a whole screen. */
  waitingSince: number;
  bonus: number;
  bonusAt: number;
  sent: number;
}

/** What a program did since a resize, for as long as it may still draw its screen again. */
interface Resize {
  /** When the last of them was. */
  at: number;
  /** How many rows had text before it. */
  filled: number;
  /** Whether it printed anything since the last of them. */
  hasPrinted: boolean;
  /** When the program last cleared the screen, since the last frame, and whether it still is. */
  clearedAt: number | null;
  isCleared: boolean;
}

const checksumOf = (row: CapturedRow | object): number => (row as CapturedRow).checksum;

export class ScreenStream {
  private readonly subscribers = new Map<number, Subscriber>();
  /** Whether something was printed since the last capture. */
  private isDirty = true;
  private dirtySince = 0;
  private printedAt = 0;
  private resize: Resize | null = null;
  private screen: CapturedScreen | null = null;
  private cancelTimer: (() => void) | null = null;
  private cancelExpiry: (() => void) | null = null;
  private timerAt = Infinity;
  /** The frames to the current screen, by the one they start from. */
  private frames = new Map<CapturedScreen | null, Uint8Array>();
  /** Screens of subscribers that left, by version, and until when. */
  private readonly kept = new Map<number, { screen: CapturedScreen; until: number }>();

  constructor(
    private readonly source: ScreenSource,
    private readonly send: (subscription: number, frame: Uint8Array) => void,
    private readonly clock: StreamClock = REAL_CLOCK,
  ) {}

  /** Whether anyone is subscribed, watching or not. */
  get hasSubscribers(): boolean {
    return this.subscribers.size > 0;
  }

  /** Whether anyone is sent frames, so that output is worth parsing at once. */
  get isWatched(): boolean {
    for (const { rate } of this.subscribers.values()) if (rate > 0) return true;
    return false;
  }

  /** Add a subscriber that has the screen of version `have`, if any. */
  subscribe(subscription: number, link: ScreenLink, rate: number, have: number | null): void {
    this.unsubscribe(subscription);
    const now = this.clock.now();
    this.subscribers.set(subscription, {
      link,
      rate,
      base: have === null ? null : this.keptScreen(have),
      inFlight: [],
      isHeldBack: false,
      paceMs: 0,
      answeredAt: now,
      acked: null,
      dueAt: now,
      lastSentAt: -Infinity,
      waitingSince: now,
      bonus: MAX_BONUS,
      bonusAt: now,
      sent: 0,
    });
    if (rate > 0) this.pump();
  }

  /**
   * Change how often a subscriber gets frames. `have` is the version it still holds: one that was
   * hidden may have let its screen go.
   */
  setRate(subscription: number, rate: number, have: number | null): void {
    const subscriber = this.subscribers.get(subscription);
    if (!subscriber) return;
    const wasPaused = subscriber.rate === 0;
    subscriber.rate = rate;
    if (rate === 0) {
      this.keepScreens(subscriber);
      subscriber.base = null;
      subscriber.acked = null;
      subscriber.inFlight = [];
      return;
    }
    if (wasPaused) {
      subscriber.base = have === null ? null : this.keptScreen(have);
      subscriber.dueAt = this.clock.now();
      subscriber.waitingSince = subscriber.dueAt;
    }
    this.pump();
  }

  unsubscribe(subscription: number): void {
    const subscriber = this.subscribers.get(subscription);
    if (!subscriber) return;
    this.keepScreens(subscriber);
    this.subscribers.delete(subscription);
  }

  /** The renderer has the screen of `version`. */
  ack(subscription: number, version: number): void {
    const subscriber = this.subscribers.get(subscription);
    if (!subscriber) return;
    const now = this.clock.now();
    const sinceLast = now - subscriber.answeredAt;
    subscriber.answeredAt = now;
    if (!subscriber.isHeldBack) subscriber.paceMs = 0;
    else subscriber.paceMs += (sinceLast - subscriber.paceMs) / (subscriber.paceMs ? 8 : 1);
    for (let next = subscriber.inFlight[0]; next; next = subscriber.inFlight[0]) {
      if (next.screen.version > version) break;
      subscriber.inFlight.shift();
      subscriber.acked = next.screen;
      if (next.screen.version !== version) continue;
      subscriber.link.sample(now, now - next.sentAt, next.isAlone);
    }
    this.pump();
  }

  /** The renderer cannot use what it has: send it a whole screen. */
  restart(subscription: number): void {
    const subscriber = this.subscribers.get(subscription);
    if (!subscriber) return;
    subscriber.base = null;
    subscriber.inFlight = [];
    subscriber.waitingSince = this.clock.now();
    this.pump();
  }

  /** The emulator is about to be resized. */
  resizing(): void {
    const at = this.clock.now();
    this.endResize(at);
    if (this.resize) Object.assign(this.resize, { at, hasPrinted: false });
    else this.resize = this.newResize(at);
  }

  private newResize(at: number): Resize {
    return {
      at,
      filled: this.source.filledRows,
      hasPrinted: false,
      clearedAt: null,
      isCleared: false,
    };
  }

  /** Forget a resize that the program had its time to answer. */
  private endResize(now: number): void {
    const { resize } = this;
    if (resize && now - Math.max(resize.at, resize.clearedAt ?? 0) >= MAX_REDRAW_MS) {
      this.resize = null;
    }
  }

  /** The emulator parsed output, which may have changed the screen. */
  printed(): void {
    const now = this.clock.now();
    this.endResize(now);
    const { resize } = this;
    if (resize) {
      resize.hasPrinted = true;
      const isCleared = this.isCleared(resize);
      if (isCleared && !resize.isCleared) resize.clearedAt = now;
      resize.isCleared = isCleared;
    }
    this.changed();
  }

  /** The emulator parsed output, or was cleared. */
  changed(): void {
    this.printedAt = this.clock.now();
    this.markDirty();
  }

  /** The emulator was resized, all at once: only for output is there more to wait for. */
  resized(): void {
    this.markDirty();
  }

  private markDirty(): void {
    if (!this.isDirty) this.dirtySince = this.clock.now();
    this.isDirty = true;
    if (this.isWatched) this.pump();
  }

  /** Send every subscriber the current screen now, whatever its rate: the session has ended. */
  flush(): void {
    this.capture();
    for (const [id, subscriber] of this.subscribers) {
      if (subscriber.rate > 0 && subscriber.base !== this.screen) this.sendTo(id, subscriber);
    }
  }

  dispose(): void {
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.cancelExpiry?.();
    this.cancelExpiry = null;
    this.subscribers.clear();
    this.kept.clear();
    this.frames.clear();
  }

  private keptScreen(version: number): CapturedScreen | null {
    if (this.screen?.version === version) return this.screen;
    return this.kept.get(version)?.screen ?? null;
  }

  /** Remember what a subscriber may hold: the last screen it confirmed, and any sent after it. */
  private keepScreens({ acked, inFlight }: Subscriber): void {
    const until = this.clock.now() + KEEP_SCREENS_MS;
    for (const screen of [acked, ...inFlight.map((sent) => sent.screen)]) {
      if (screen) this.kept.set(screen.version, { screen, until });
    }
    this.expireKept();
  }

  /** Let go of the kept screens whose time is over, and come back for the rest. */
  private expireKept(): void {
    this.cancelExpiry?.();
    this.cancelExpiry = null;
    const now = this.clock.now();
    let next = Infinity;
    for (const [version, { until }] of this.kept) {
      if (until <= now) this.kept.delete(version);
      else next = Math.min(next, until);
    }
    if (next < Infinity) this.cancelExpiry = this.clock.after(next - now, () => this.expireKept());
  }

  private capture(): void {
    if (!this.isDirty && this.screen) return;
    const screen = this.source.capture();
    this.isDirty = false;
    if (this.resize) {
      // Another resize, or the answer to this one, may still be on its way.
      const now = this.clock.now();
      this.endResize(now);
      if (this.resize) this.resize = this.newResize(this.resize.at);
    }
    if (screen === this.screen) return;
    this.screen = screen;
    this.frames.clear();
  }

  /** Send what is due, and come back when more will be. */
  private pump(): void {
    const now = this.clock.now();
    let next = Infinity;
    const settledAt = this.settledAt();
    for (const [id, subscriber] of this.subscribers) {
      if (subscriber.rate === 0) continue;
      if (!this.isDirty && subscriber.base === this.screen && this.screen) continue;
      const interval = 1000 / subscriber.rate;
      // An ack pumps again.
      const pace = Math.max(interval, subscriber.paceMs);
      if (subscriber.inFlight.length >= subscriber.link.flightLimit(now, pace)) {
        subscriber.isHeldBack = true;
        continue;
      }
      const at = subscriber.base
        ? Math.max(settledAt, this.allowedAt(subscriber, now))
        : Math.min(settledAt, subscriber.waitingSince + NEWCOMER_HOLD_MS);
      if (at > now) {
        next = Math.min(next, at);
        continue;
      }
      this.capture();
      if (subscriber.base !== this.screen) this.sendTo(id, subscriber);
    }
    this.wakeAt(next);
  }

  /** When what the program prints is worth showing: once it pauses, or finishes its frame. */
  private settledAt(): number {
    if (!this.isDirty) return -Infinity;
    if (this.source.isMidFrame) return this.dirtySince + MAX_HOLD_MS;
    const settled = Math.min(this.printedAt + QUIET_MS, this.dirtySince + MAX_SETTLE_MS);
    return this.resize ? Math.max(settled, this.redrawnAt(this.resize)) : settled;
  }

  private isCleared({ filled }: Resize): boolean {
    return this.source.filledRows < filled * REDRAWN_SHARE;
  }

  /** When the program will have drawn its screen again after a resize, by what it did so far. */
  private redrawnAt(resize: Resize): number {
    const { at, hasPrinted, clearedAt } = resize;
    // While the size still changes, the program may not get to draw at any one of them.
    if (!hasPrinted && this.source.isDrawnByProgram) return at + MAX_REDRAW_MS;
    if (clearedAt === null) return -Infinity;
    if (resize.isCleared) return clearedAt + MAX_REDRAW_MS;
    return Math.min(this.printedAt + REDRAW_QUIET_MS, this.dirtySince + MAX_REDRAW_MS);
  }

  /** When a subscriber's rate allows its next frame. */
  private allowedAt(subscriber: Subscriber, now: number): number {
    if (now >= subscriber.dueAt) return subscriber.dueAt;
    const refilled = Math.floor((now - subscriber.bonusAt) / BONUS_REFILL_MS);
    if (refilled > 0) {
      subscriber.bonus = Math.min(MAX_BONUS, subscriber.bonus + refilled);
      subscriber.bonusAt += refilled * BONUS_REFILL_MS;
    }
    if (subscriber.bonus === 0) return subscriber.dueAt;
    // Only for a change that nothing follows: a steady stream keeps to the rate.
    const early = Math.max(this.printedAt + QUIET_MS, subscriber.lastSentAt + MIN_GAP_MS);
    return Math.min(early, subscriber.dueAt);
  }

  private sendTo(id: number, subscriber: Subscriber): void {
    const { screen } = this;
    if (!screen) return;
    const now = this.clock.now();
    const interval = 1000 / subscriber.rate;
    if (now < subscriber.dueAt) subscriber.bonus--;
    // Frames are due at fixed steps, so that one sent late does not delay the ones after it.
    else if (now - subscriber.dueAt < interval) subscriber.dueAt += interval;
    else subscriber.dueAt = now + interval;
    subscriber.lastSentAt = now;
    const withChecksum = ++subscriber.sent % CHECKSUM_EVERY === 0;
    const { base } = subscriber;
    let frame = withChecksum ? undefined : this.frames.get(base);
    if (frame) frame = frame.slice();
    else {
      frame = encodeFrame(base, screen, { withChecksum, checksumOf });
      if (!withChecksum) this.frames.set(base, frame.slice());
    }
    addressTo(frame, id);
    subscriber.base = screen;
    const isAlone = subscriber.inFlight.length === 0;
    subscriber.isHeldBack = false;
    subscriber.inFlight.push({ screen, sentAt: now, isAlone });
    this.send(id, frame);
  }

  private wakeAt(at: number): void {
    if (at === this.timerAt) return;
    this.cancelTimer?.();
    this.cancelTimer = null;
    this.timerAt = at;
    if (at === Infinity) return;
    this.cancelTimer = this.clock.after(Math.max(0, at - this.clock.now()), () => {
      this.cancelTimer = null;
      this.timerAt = Infinity;
      this.pump();
    });
  }
}
