import { describe, expect, test } from "bun:test";

import { Terminal } from "@xterm/headless";

import { ByteReader } from "@/terminal-screen/byte-stream";
import {
  encodeFrame,
  isSameScreen,
  SCREEN_HEADER_SIZE,
  subscriptionOf,
} from "@/terminal-screen/screen-frame";
import { ScreenReceiver } from "@/terminal-screen/screen-receiver";
import { rowText } from "@/terminal-screen/screen-text";

import { seededRandom } from "../../scripts/bench-terminal/synthetic";
import { ScreenSource } from "./screen-source";
import { ScreenLink, ScreenStream, type StreamClock } from "./screen-stream";

/** A clock that only moves when told to, running the timers it passes. */
class FakeClock implements StreamClock {
  time = 0;
  private timers: { at: number; run: () => void }[] = [];

  now = () => this.time;

  after = (ms: number, run: () => void) => {
    const timer = { at: this.time + ms, run };
    this.timers.push(timer);
    return () => {
      this.timers = this.timers.filter((other) => other !== timer);
    };
  };

  advance(ms: number): void {
    const end = this.time + ms;
    for (;;) {
      const next = this.timers.filter(({ at }) => at <= end).toSorted((a, b) => a.at - b.at)[0];
      if (!next) break;
      this.timers = this.timers.filter((other) => other !== next);
      this.time = Math.max(this.time, next.at);
      next.run();
    }
    this.time = end;
  }
}

const encode = (text: string) => new TextEncoder().encode(text);

function session(cols = 80, rows = 24) {
  const clock = new FakeClock();
  const terminal = new Terminal({ cols, rows, scrollback: 200, allowProposedApi: true });
  const source = new ScreenSource(terminal, () => {});
  const frames: { subscription: number; frame: Uint8Array; at: number }[] = [];
  const stream = new ScreenStream(
    source,
    (subscription, frame) => frames.push({ subscription, frame, at: clock.time }),
    clock,
  );
  const print = (text: string) => {
    source.parse(encode(text));
    stream.printed();
  };
  const resize = (newCols: number, newRows: number) => {
    stream.resizing();
    terminal.resize(newCols, newRows);
    source.renumber();
    stream.changed();
  };
  /** The rows with text a renderer would show now. */
  const shownRows = () => {
    const receiver = new ScreenReceiver();
    for (const { frame } of frames) receiver.receive(frame, () => {});
    const rows = receiver.screen?.rows.map((row) => rowText(row).text) ?? [];
    return rows.filter((text) => text !== "");
  };
  return { clock, terminal, source, stream, frames, print, resize, shownRows };
}

describe("ScreenStream after a resize", () => {
  const LINES = Array.from({ length: 20 }, (_, line) => `line ${line}`);
  const screenOf = (word: string) => `\x1b[H${LINES.map((line) => `${word} ${line}`).join("\r\n")}`;
  const watched = (enter = "") => {
    const made = session();
    made.stream.subscribe(1, new ScreenLink(), 60, null);
    made.print(`${enter}${screenOf("old")}`);
    made.clock.advance(1000);
    return made;
  };

  test("a shell's screen is sent at once", () => {
    const { clock, frames, resize } = watched();
    const before = frames.length;
    resize(60, 24);
    clock.advance(2);
    expect(frames).toHaveLength(before + 1);
  });

  test("a screen that was cleared is sent once it is drawn again", () => {
    for (const enter of ["", "\x1b[?1049h", "\x1b[?25l"]) {
      const { clock, resize, print, shownRows } = watched(enter);
      resize(60, 24);
      clock.advance(20);
      print("\x1b[2J");
      clock.advance(30);
      expect(shownRows()).toHaveLength(20);
      print(screenOf("new"));
      clock.advance(6);
      expect(shownRows()[0]).toBe("new line 0");
      expect(shownRows()).toHaveLength(20);
    }
  });

  test("what a program draws on the normal screen is not sent wrapped while it may redraw", () => {
    const { clock, frames, resize, print } = watched("\x1b[?25l");
    const before = frames.length;
    // Longer than it can take to answer one size, and never answered in time.
    for (let cols = 79; cols > 60; cols--) {
      resize(cols, 24);
      clock.advance(50);
    }
    expect(frames).toHaveLength(before);
    print(screenOf("new"));
    clock.advance(6);
    expect(frames.length).toBeGreaterThan(before);
  });

  test("a clear at the end of a long drag is not seen either", () => {
    const { clock, resize, print, shownRows } = watched("\x1b[?25l");
    for (let cols = 79; cols > 60; cols--) {
      resize(cols, 24);
      clock.advance(20);
      print("\x1b[2J");
      clock.advance(12);
      expect(shownRows().length).toBeGreaterThan(0);
      print(screenOf("new"));
      clock.advance(1);
      expect(shownRows().length).toBeGreaterThan(0);
    }
  });

  test("a program that does not answer, or leaves the screen cleared, is shown after a while", () => {
    const silent = watched("\x1b[?25l");
    const before = silent.frames.length;
    silent.resize(60, 24);
    silent.clock.advance(160);
    expect(silent.frames).toHaveLength(before + 1);
    const cleared = watched();
    cleared.resize(60, 24);
    cleared.print("\x1b[2J");
    cleared.clock.advance(160);
    expect(cleared.shownRows()).toHaveLength(0);
  });

  test("a clear long after a resize is sent as any change", () => {
    const { clock, resize, print, shownRows } = watched();
    resize(60, 24);
    clock.advance(5000);
    print("\x1b[2J");
    clock.advance(6);
    expect(shownRows()).toHaveLength(0);
  });
});

describe("ScreenStream", () => {
  test("a new subscriber gets the whole screen, then changes", () => {
    const { clock, stream, frames, print, source } = session();
    print("hello");
    clock.advance(100);
    expect(frames).toHaveLength(0);
    stream.subscribe(7, new ScreenLink(), 60, null);
    expect(frames).toHaveLength(1);
    expect(subscriptionOf(frames[0]!.frame)).toBe(7);
    print(" world");
    clock.advance(20);
    expect(frames).toHaveLength(2);
    const receiver = new ScreenReceiver();
    for (const { frame } of frames) receiver.receive(frame, () => {});
    expect(isSameScreen(receiver.screen!, source.capture())).toBe(true);
  });

  test("an echo after a pause is sent at once, and pieces of a frame go out together", () => {
    const { clock, stream, frames, print } = session();
    stream.subscribe(1, new ScreenLink(), 60, null);
    clock.advance(500);
    const before = frames.length;
    print("a");
    clock.advance(1);
    expect(frames).toHaveLength(before + 1);
    clock.advance(500);
    print("\x1b[H");
    clock.advance(0.5);
    print("one ");
    clock.advance(0.5);
    print("two");
    clock.advance(10);
    expect(frames).toHaveLength(before + 2);
  });

  test("synchronized output is sent once it is complete", () => {
    const { clock, stream, frames, print } = session();
    stream.subscribe(1, new ScreenLink(), 60, null);
    clock.advance(500);
    const before = frames.length;
    print("\x1b[?2026hhalf");
    clock.advance(50);
    expect(frames).toHaveLength(before);
    print(" done\x1b[?2026l");
    clock.advance(2);
    expect(frames).toHaveLength(before + 1);
  });

  test("a steady 60 fps program keeps its rate, and a slower subscriber its own", () => {
    const { clock, stream, frames, print } = session();
    const [fast, slow] = [new ScreenLink(), new ScreenLink()];
    stream.subscribe(1, fast, 60, null);
    stream.subscribe(2, slow, 15, null);
    let acked = 0;
    for (let frame = 0; frame < 300; frame++) {
      print(`\x1b[Hframe ${frame}`);
      // A little late or early, as real programs are.
      clock.advance(1000 / 60 + (frame % 2 ? 1.5 : -1.5));
      for (; acked < frames.length; acked++) {
        const { subscription, frame: message } = frames[acked]!;
        const receiver = new ScreenReceiver();
        receiver.receive(message, () => {});
        stream.ack(subscription, Number.MAX_SAFE_INTEGER);
      }
    }
    const count = (id: number) => frames.filter(({ subscription }) => subscription === id).length;
    expect(count(1)).toBeGreaterThanOrEqual(295);
    expect(count(2)).toBeGreaterThanOrEqual(74);
    expect(count(2)).toBeLessThanOrEqual(140);
  });

  test("a renderer that stops answering is sent a few frames, then the newest when it does", () => {
    const { clock, stream, frames, print, source } = session();
    const link = new ScreenLink();
    stream.subscribe(1, link, 60, null);
    clock.advance(20);
    stream.ack(1, source.capture().version);
    for (let frame = 0; frame < 600; frame++) {
      print(`\x1b[Hframe ${frame}`);
      clock.advance(17);
    }
    expect(frames.length).toBeLessThan(10);
    const receiver = new ScreenReceiver();
    for (const { frame } of frames.splice(0)) receiver.receive(frame, () => {});
    stream.ack(1, receiver.screen!.version);
    clock.advance(20);
    expect(frames).toHaveLength(1);
    receiver.receive(frames[0]!.frame, () => {});
    expect(isSameScreen(receiver.screen!, source.capture())).toBe(true);
  });

  test("a far link whose delays vary keeps its rate, and one that queues gets no more", () => {
    /** Frames sent in the last second of a minute, each answered after `delay` of the time. */
    const framesWith = (delay: (now: number) => number) => {
      const { clock, stream, frames, print } = session();
      stream.subscribe(1, new ScreenLink(), 60, null);
      const answers: { at: number; version: number }[] = [];
      const receiver = new ScreenReceiver();
      let seen = 0;
      let most = 0;
      let lastSecond = 0;
      for (let frame = 0; frame < 3600; frame++) {
        print(`\x1b[Hframe ${frame}`);
        clock.advance(1000 / 60);
        for (; seen < frames.length; seen++) {
          const version = receiver.receive(frames[seen]!.frame, () => {})!.state.version;
          // In order: none overtakes the one before it.
          const at = Math.max(answers.at(-1)?.at ?? 0, clock.now() + delay(clock.now()));
          answers.push({ at, version });
          if (frame >= 3540) lastSecond++;
        }
        while (answers[0] && answers[0].at <= clock.now()) stream.ack(1, answers.shift()!.version);
        // Past the first frames, sent before anything is known of the link.
        if (frame > 300) most = Math.max(most, answers.length);
      }
      return { lastSecond, most };
    };
    let turn = 0;
    // 100 to 300 ms, in an order that holds the least and the most.
    const jittery = framesWith(() => 100 + ((turn++ * 7) % 21) * 10);
    expect(jittery.lastSecond).toBeGreaterThanOrEqual(58);
    // One that moved away, and had to be measured again.
    const moved = framesWith((now) => (now < 20_000 ? 5 : 250));
    expect(moved.lastSecond).toBeGreaterThanOrEqual(58);
    // A link that carries ten frames a second.
    let freeAt = 0;
    const slow = framesWith((now) => {
      freeAt = Math.max(freeAt, now) + 100;
      return freeAt - now;
    });
    expect(slow.lastSecond).toBeLessThanOrEqual(12);
    // Within a second of the newest screen.
    expect(slow.most).toBeLessThanOrEqual(10);
  });

  test("hidden subscribers get nothing, and what they missed at once when shown", () => {
    const { clock, stream, frames, print, source } = session();
    const link = new ScreenLink();
    stream.subscribe(1, link, 60, null);
    clock.advance(20);
    const receiver = new ScreenReceiver();
    receiver.receive(frames.shift()!.frame, () => {});
    stream.ack(1, receiver.screen!.version);
    stream.setRate(1, 0, null);
    for (let line = 0; line < 100; line++) {
      print(`line ${line}\r\n`);
      clock.advance(5);
    }
    clock.advance(1000);
    expect(frames).toHaveLength(0);
    stream.setRate(1, 60, receiver.screen!.version);
    expect(frames).toHaveLength(1);
    receiver.receive(frames[0]!.frame, () => {});
    expect(isSameScreen(receiver.screen!, source.capture())).toBe(true);
  });

  test("a screen kept for a renderer that left goes after a while, without any other leaving", () => {
    const { clock, stream, frames, print } = session();
    stream.subscribe(1, new ScreenLink(), 60, null);
    clock.advance(20);
    const receiver = new ScreenReceiver();
    receiver.receive(frames.shift()!.frame, () => {});
    const { version } = receiver.screen!;
    stream.ack(1, version);
    stream.unsubscribe(1);
    const isWholeFor = (subscription: number) => {
      print("more");
      stream.subscribe(subscription, new ScreenLink(), 60, version);
      clock.advance(20);
      const whole = new ScreenReceiver();
      const isWhole = whole.receive(frames.at(-1)!.frame, () => {}) !== null;
      stream.unsubscribe(subscription);
      return isWhole;
    };
    clock.advance(10_000);
    expect(isWholeFor(2)).toBe(false);
    clock.advance(31_000);
    expect(isWholeFor(3)).toBe(true);
  });

  test("subscribers at the same screen share a frame's encoding", () => {
    const { clock, stream, frames, print } = session();
    const link = new ScreenLink();
    for (const id of [1, 2, 3]) stream.subscribe(id, link, 60, null);
    clock.advance(100);
    frames.length = 0;
    print("shared");
    clock.advance(5);
    expect(frames).toHaveLength(3);
    const bodies = frames.map(({ frame }) => Buffer.from(frame.subarray(5)).toString("hex"));
    expect(new Set(bodies).size).toBe(1);
  });
});

/** One renderer in the simulation, on a connection that delivers late, in order, and can drop. */
class SimulatedRenderer {
  readonly receiver = new ScreenReceiver();
  link = new ScreenLink();
  toRenderer: Uint8Array[] = [];
  toHost: (() => void)[] = [];
  isConnected = true;

  constructor(readonly id: number) {}
}

/**
 * One random run: output, resizes, rate changes, drops, delays and corrupted frames in any order.
 * Whenever a renderer has taken everything it was sent, its screen is the host's as of then.
 */
function simulate(seed: number, steps: number): void {
  const random = seededRandom(seed);
  const pick = (count: number) => Math.floor(random() * count);
  const { clock, terminal, source, stream, frames, print } = session(20 + pick(60), 4 + pick(20));
  const renderers = Array.from({ length: 1 + pick(3) }, (_, i) => new SimulatedRenderer(i + 1));
  const sentScreens = new Map<number, ReturnType<ScreenSource["capture"]>>();
  const collect = () => {
    for (const { subscription, frame } of frames.splice(0)) {
      sentScreens.set(source.capture().version, source.capture());
      const renderer = renderers[subscription - 1]!;
      if (renderer.isConnected) renderer.toRenderer.push(frame);
    }
  };
  const deliver = (renderer: SimulatedRenderer) => {
    const frame = renderer.toRenderer.shift();
    if (!frame) return;
    const applied = renderer.receiver.receive(frame, () => {
      renderer.toHost.push(() => stream.restart(renderer.id));
    });
    if (!applied) return;
    const { version } = applied.state;
    const sent = sentScreens.get(version);
    if (sent && !isSameScreen(sent, applied.state)) {
      throw new Error(`Seed ${seed}: version ${version} arrived different`);
    }
    renderer.toHost.push(() => stream.ack(renderer.id, version));
  };
  const reconnect = (renderer: SimulatedRenderer) => {
    renderer.isConnected = true;
    renderer.link = new ScreenLink();
    if (random() < 0.2) renderer.receiver.release();
    const have = renderer.receiver.announce();
    stream.subscribe(renderer.id, renderer.link, 60, have);
  };
  for (const renderer of renderers) reconnect(renderer);

  for (let step = 0; step < steps; step++) {
    const renderer = renderers[pick(renderers.length)]!;
    const action = random();
    if (action < 0.45) print(randomOutput(random, terminal.cols, terminal.rows));
    else if (action < 0.7) clock.advance(random() * 40);
    else if (action < 0.85) for (let left = pick(4); left >= 0; left--) deliver(renderer);
    else if (action < 0.93) renderer.toHost.shift()?.();
    else if (action < 0.95) {
      const rate = [0, 15, 30, 60][pick(4)]!;
      if (rate === 0 && random() < 0.3) renderer.receiver.release();
      const have = renderer.receiver.announce();
      renderer.toHost.push(() => stream.setRate(renderer.id, rate, have));
    } else if (action < 0.97 && renderer.isConnected) {
      renderer.isConnected = false;
      renderer.toRenderer = [];
      renderer.toHost = [];
      stream.unsubscribe(renderer.id);
    } else if (action < 0.98 && !renderer.isConnected) reconnect(renderer);
    else if (action < 0.99) {
      terminal.resize(10 + pick(80), 3 + pick(25));
      source.renumber();
      stream.changed();
    } else if (renderer.toRenderer.length > 1 && !isWholeFrame(renderer.toRenderer[0]!)) {
      // Never by the connection, which is reliable: a renderer that went wrong and must recover.
      renderer.toRenderer.shift();
    }
    collect();
  }

  // Everything settles: each renderer ends with the host's screen.
  print("\x1b[?2026l");
  for (const renderer of renderers) {
    if (!renderer.isConnected) reconnect(renderer);
    const have = renderer.receiver.announce();
    renderer.toHost.push(() => stream.setRate(renderer.id, 60, have));
  }
  for (let round = 0; round < 60; round++) {
    clock.advance(50);
    collect();
    for (const renderer of renderers) {
      while (renderer.toRenderer.length) deliver(renderer);
      for (const answer of renderer.toHost.splice(0)) answer();
    }
    collect();
  }
  const final = source.capture();
  for (const { id, receiver } of renderers) {
    if (!receiver.screen || !isSameScreen(receiver.screen, final)) {
      const got = receiver.screen?.version ?? "nothing";
      throw new Error(`Seed ${seed}: renderer ${id} ended at ${got}, the host at ${final.version}`);
    }
  }
}

/** Whether a frame builds on nothing: the number after its version is 0. */
function isWholeFrame(frame: Uint8Array): boolean {
  const input = new ByteReader(frame, SCREEN_HEADER_SIZE);
  input.varint();
  return input.varint() === 0;
}

const SNIPPETS = [
  "\r\n",
  "word ",
  "\x1b[2J",
  "\x1b[K",
  "\x1b[1K",
  "\x1b[31m",
  "\x1b[48;2;10;20;30m",
  "\x1b[0m",
  "漢字",
  "e\u0301",
  "👩‍💻",
  "\x1b[L",
  "\x1b[M",
  "\x1b[3S",
  "\x1b[2T",
  "\x1b[?1049h",
  "\x1b[?1049l",
  "\x1b[?25l",
  "\x1b[?25h",
  "\x1b[?2026h",
  "\x1b[?2026l",
  "\x1b[3J",
  "\x1b[5@",
  "\x1b[4P",
  "\x1b[6X",
  "\t",
  "\x1b]0;title\x07",
  "\x1b]8;;https://a.test\x07link\x1b]8;;\x07",
  "\x1b[4:3mcurl\x1b[0m",
  "\x1bc",
  "\x1b[2;5r",
  "\x1b[r",
  "────────",
];

function randomOutput(random: () => number, cols: number, rows: number): string {
  let output = "";
  for (let left = 1 + Math.floor(random() * 6); left > 0; left--) {
    output +=
      random() < 0.3
        ? `\x1b[${1 + Math.floor(random() * rows)};${1 + Math.floor(random() * cols)}H`
        : SNIPPETS[Math.floor(random() * SNIPPETS.length)]!;
  }
  return output;
}

describe("the protocol in simulation", () => {
  // `SCREEN_SEEDS=10000` runs the long version, and `SCREEN_SEEDS_FROM` starts at another seed.
  const seeds = Number(process.env.SCREEN_SEEDS ?? 300);
  const first = Number(process.env.SCREEN_SEEDS_FROM ?? 1);
  test(`renderers end with the host's screen over ${seeds} random runs`, () => {
    for (let seed = first; seed < first + seeds; seed++) simulate(seed, 200);
  }, 600_000);
});

test("a frame from an unrelated screen never passes as current", () => {
  const { source, print } = session();
  print("a");
  const first = source.capture();
  print("b");
  const second = source.capture();
  let mismatches = 0;
  const receiver = new ScreenReceiver();
  expect(receiver.receive(encodeFrame(first, second), () => mismatches++)).toBeNull();
  expect(receiver.receive(encodeFrame(first, second), () => mismatches++)).toBeNull();
  expect(mismatches).toBe(1);
  expect(receiver.receive(encodeFrame(null, second), () => mismatches++)?.isWhole).toBe(true);
});
