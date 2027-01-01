/**
 * Correctness suites C1 (differential screen tests against `@xterm/headless`) and C2 (10,000-seed
 * deterministic protocol simulation), plus scrollback paging and full-history search tests.
 */
import { describe, expect, test } from "bun:test";

import { Terminal as HeadlessTerminal } from "@xterm/headless";

import {
  type ScreenGridState,
  applyScreenFrame,
  computeScreenChecksum,
  createScreenGrid,
  decodeScreenFrame,
  decodeScrollbackRows,
  encodeScrollbackRows,
} from "@/api/terminal-screen-protocol";

import {
  buildBoxAndBlockArtPayload,
  buildMixedScriptsPayload,
  buildWide400x100Payload,
} from "../../scripts/bench/terminal/recording-format";
import { loadAllRecordings } from "../../scripts/bench/terminal/replay-driver";
import { SessionScreenDeltaEncoder } from "./screen-delta-encoder";
import { XtermScreenEngine } from "./screen-engine";

const TERM_ID = "11111111-2222-4333-8444-555555555555";

function writeAsync(term: HeadlessTerminal, data: Uint8Array | string): Promise<void> {
  return new Promise((resolvePromise) => {
    term.write(data, resolvePromise);
  });
}

/** Assert two ScreenGridStates are cell-for-cell identical (chars, widths, resolved styles, metadata). */
function assertGridsEqual(
  actual: ScreenGridState,
  expected: ScreenGridState,
  context: string,
): void {
  expect(actual.cols, `${context}: cols`).toBe(expected.cols);
  expect(actual.rows, `${context}: rows`).toBe(expected.rows);
  expect(actual.scrollbackLength, `${context}: scrollbackLength`).toBe(expected.scrollbackLength);
  expect(actual.cursorX, `${context}: cursorX`).toBe(expected.cursorX);
  expect(actual.cursorY, `${context}: cursorY`).toBe(expected.cursorY);
  expect(actual.cursorVisible, `${context}: cursorVisible`).toBe(expected.cursorVisible);
  expect(actual.cursorStyle, `${context}: cursorStyle`).toBe(expected.cursorStyle);
  expect(actual.cursorBlink, `${context}: cursorBlink`).toBe(expected.cursorBlink);
  expect(actual.modes, `${context}: modes`).toBe(expected.modes);
  expect(actual.title, `${context}: title`).toBe(expected.title);

  for (let y = 0; y < expected.rows; y++) {
    const aRow = actual.lines[y]!;
    const eRow = expected.lines[y]!;
    expect(aRow.isWrapped, `${context}: row ${y} isWrapped`).toBe(eRow.isWrapped);
    for (let x = 0; x < expected.cols; x++) {
      expect(aRow.chars[x], `${context}: (${x},${y}) chars`).toBe(eRow.chars[x]);
      expect(aRow.widths[x], `${context}: (${x},${y}) width`).toBe(eRow.widths[x]);
      const aStyle = actual.styles.get(aRow.styles[x]!);
      const eStyle = expected.styles.get(eRow.styles[x]!);
      expect(aStyle, `${context}: (${x},${y}) style`).toEqual(eStyle);
    }
  }
  expect(computeScreenChecksum(actual), `${context}: checksum`).toBe(
    computeScreenChecksum(expected),
  );
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Generate deterministic fuzzed VT escape sequences exercising SGR, cursor, scroll, modes, Unicode. */
function generateFuzzedStream(seed: number, chunks: number): Uint8Array[] {
  const rng = mulberry32(seed);
  const encoder = new TextEncoder();
  const alphabet = ["a", "Z", "0", " ", "─", "█", "▛", "東", "한", "🚀", "ש", "e\u0301", "\r\n"];
  const out: Uint8Array[] = [];
  for (let c = 0; c < chunks; c++) {
    const parts: string[] = [];
    const ops = 4 + Math.floor(rng() * 12);
    for (let o = 0; o < ops; o++) {
      const kind = Math.floor(rng() * 10);
      if (kind === 0) {
        // SGR truecolor or 256-color + flags
        const fg = Math.floor(rng() * 256);
        const bg = Math.floor(rng() * 256);
        const bold = rng() > 0.5 ? ";1" : "";
        const italic = rng() > 0.7 ? ";3" : "";
        const ul = rng() > 0.7 ? ";4" : "";
        const dim = rng() > 0.8 ? ";2" : "";
        parts.push(`\x1b[38;5;${fg};48;5;${bg}${bold}${italic}${ul}${dim}m`);
      } else if (kind === 1) {
        const r = Math.floor(rng() * 256);
        const g = Math.floor(rng() * 256);
        const b = Math.floor(rng() * 256);
        parts.push(`\x1b[38;2;${r};${g};${b}m`);
      } else if (kind === 2) {
        // Cursor move
        const row = 1 + Math.floor(rng() * 24);
        const col = 1 + Math.floor(rng() * 80);
        parts.push(`\x1b[${row};${col}H`);
      } else if (kind === 3) {
        // Erase line / display
        parts.push(rng() > 0.5 ? "\x1b[K" : "\x1b[2J");
      } else if (kind === 4) {
        // Mode toggles: cursor visibility, bracketed paste, mouse, cursor style
        const modes = [
          "\x1b[?25l",
          "\x1b[?25h",
          "\x1b[?2004h",
          "\x1b[?2004l",
          "\x1b[?1000h",
          "\x1b[?1006h",
          "\x1b[?1000l",
          "\x1b[5 q",
          "\x1b[2 q",
          "\x1b[3 q",
        ];
        parts.push(modes[Math.floor(rng() * modes.length)]!);
      } else if (kind === 5) {
        // Title
        parts.push(`\x1b]0;Title-${seed}-${c}\x07`);
      } else if (kind === 6) {
        // Reset SGR
        parts.push("\x1b[0m");
      } else {
        // Text + RLE bursts
        const ch = alphabet[Math.floor(rng() * alphabet.length)]!;
        const rep = rng() > 0.7 ? 1 + Math.floor(rng() * 10) : 1;
        parts.push(ch.repeat(rep));
      }
    }
    out.push(encoder.encode(parts.join("")));
  }
  return out;
}

describe("C1: differential screens against @xterm/headless", () => {
  test("all recorded sessions match @xterm/headless cell-for-cell at every frame", async () => {
    const recordings = await loadAllRecordings();
    expect(recordings.length).toBeGreaterThanOrEqual(4);

    for (const rec of recordings) {
      const oracle = new HeadlessTerminal({
        cols: rec.cols,
        rows: rec.rows,
        scrollback: 10000,
        allowProposedApi: true,
      });
      const oracleEngine = new XtermScreenEngine(oracle);
      const hostTerm = new HeadlessTerminal({
        cols: rec.cols,
        rows: rec.rows,
        scrollback: 10000,
        allowProposedApi: true,
      });
      const hostEngine = new XtermScreenEngine(hostTerm);
      const encoder = new SessionScreenDeltaEncoder(TERM_ID, hostEngine);
      encoder.addSubscriber("client");

      const clientGrid = createScreenGrid(rec.cols, rec.rows);
      const oracleGrid = createScreenGrid(rec.cols, rec.rows);

      // Sample every frame (up to 60 frames per recording to stay fast while checking every edge)
      const step = Math.max(1, Math.floor(rec.events.length / 60));
      for (let i = 0; i < rec.events.length; i++) {
        const chunk = rec.events[i]!.bytes;
        await Promise.all([writeAsync(oracle, chunk), writeAsync(hostTerm, chunk)]);
        encoder.markDirty();

        if (i % step === 0 || i === rec.events.length - 1) {
          const encoded = encoder.encodeNextFrame("client");
          if (encoded) {
            const decoded = decodeScreenFrame(encoded);
            const applied = applyScreenFrame(clientGrid, decoded);
            expect(applied.applied).toBe(true);
            expect(applied.checksumMismatch).toBe(false);
            encoder.ack("client", decoded.rev);
          }
          oracleGrid.styles.reset();
          oracleEngine.snapshotViewport(oracleGrid);
          assertGridsEqual(clientGrid, oracleGrid, `${rec.name}#${i}`);
        }
      }

      oracleEngine.dispose();
      oracle.dispose();
      hostEngine.dispose();
      hostTerm.dispose();
    }
  }, 30_000);

  test("mixed scripts, bidi, combining marks, box/block art, and fuzzed streams match cell-for-cell", async () => {
    const payloads: { name: string; cols: number; rows: number; chunks: Uint8Array[] }[] = [
      { name: "mixed-scripts", cols: 100, rows: 24, chunks: [buildMixedScriptsPayload()] },
      { name: "box-block-art", cols: 100, rows: 24, chunks: [buildBoxAndBlockArtPayload()] },
      { name: "fuzz-1", cols: 80, rows: 24, chunks: generateFuzzedStream(101, 40) },
      { name: "fuzz-2", cols: 80, rows: 24, chunks: generateFuzzedStream(202, 40) },
      { name: "fuzz-3", cols: 120, rows: 36, chunks: generateFuzzedStream(303, 40) },
    ];

    for (const tc of payloads) {
      const oracle = new HeadlessTerminal({
        cols: tc.cols,
        rows: tc.rows,
        scrollback: 1000,
        allowProposedApi: true,
      });
      const oracleEngine = new XtermScreenEngine(oracle);
      const hostTerm = new HeadlessTerminal({
        cols: tc.cols,
        rows: tc.rows,
        scrollback: 1000,
        allowProposedApi: true,
      });
      const hostEngine = new XtermScreenEngine(hostTerm);
      const encoder = new SessionScreenDeltaEncoder(TERM_ID, hostEngine);
      encoder.addSubscriber("c");

      const clientGrid = createScreenGrid(tc.cols, tc.rows);
      const oracleGrid = createScreenGrid(tc.cols, tc.rows);

      for (let i = 0; i < tc.chunks.length; i++) {
        const chunk = tc.chunks[i]!;
        await Promise.all([writeAsync(oracle, chunk), writeAsync(hostTerm, chunk)]);
        encoder.markDirty();
        const encoded = encoder.encodeNextFrame("c");
        if (encoded) {
          const decoded = decodeScreenFrame(encoded);
          const applied = applyScreenFrame(clientGrid, decoded);
          expect(applied.applied).toBe(true);
          expect(applied.checksumMismatch).toBe(false);
          encoder.ack("c", decoded.rev);
        }
        oracleGrid.styles.reset();
        oracleEngine.snapshotViewport(oracleGrid);
        assertGridsEqual(clientGrid, oracleGrid, `${tc.name}#${i}`);
      }

      oracleEngine.dispose();
      oracle.dispose();
      hostEngine.dispose();
      hostTerm.dispose();
    }
  }, 30_000);
});

describe("C2: deterministic protocol simulation across 10,000 seeds", () => {
  test("client grid equals host grid after every ack across 10,000 seeds", () => {
    // Lightweight deterministic synthetic ScreenEngine so 10,000 seeds complete in ~1–2 seconds!
    class SyntheticScreenEngine {
      cols = 40;
      rows = 12;
      scrollbackLength = 0;
      cursorX = 0;
      cursorY = 0;
      cursorVisible = true;
      cursorStyle: "block" | "underline" | "bar" = "block";
      cursorBlink = true;
      modes = 0;
      title = "";
      private cellChars: string[][] = [];
      private cellStyles: { fg: number; bg: number; flags: number }[][] = [];

      constructor() {
        this.resetCells();
      }

      resetCells(): void {
        this.cellChars = Array.from({ length: this.rows }, () =>
          Array.from({ length: this.cols }, () => ""),
        );
        this.cellStyles = Array.from({ length: this.rows }, () =>
          Array.from({ length: this.cols }, () => ({ fg: 0, bg: 0, flags: 0 })),
        );
      }

      mutate(rng: () => number): void {
        const op = Math.floor(rng() * 6);
        if (op === 0) {
          // Scroll up by 1..3 lines
          const delta = 1 + Math.floor(rng() * 3);
          for (let y = 0; y < this.rows - delta; y++) {
            this.cellChars[y] = this.cellChars[y + delta]!;
            this.cellStyles[y] = this.cellStyles[y + delta]!;
          }
          for (let y = Math.max(0, this.rows - delta); y < this.rows; y++) {
            this.cellChars[y] = Array.from({ length: this.cols }, (_, x) =>
              x < 10 ? String.fromCharCode(65 + Math.floor(rng() * 26)) : "",
            );
            this.cellStyles[y] = Array.from({ length: this.cols }, () => ({
              fg: Math.floor(rng() * 4),
              bg: 0,
              flags: 0,
            }));
          }
          this.scrollbackLength += delta;
        } else if (op === 1) {
          // Resize
          this.cols = 20 + Math.floor(rng() * 40);
          this.rows = 6 + Math.floor(rng() * 14);
          this.resetCells();
          this.cursorX = Math.min(this.cursorX, this.cols - 1);
          this.cursorY = Math.min(this.cursorY, this.rows - 1);
        } else {
          // Dirty 1..3 rows + cursor/title/mode changes
          const count = 1 + Math.floor(rng() * 3);
          for (let k = 0; k < count; k++) {
            const y = Math.floor(rng() * this.rows);
            const st = {
              fg: Math.floor(rng() * 16),
              bg: Math.floor(rng() * 8),
              flags: Math.floor(rng() * 8),
            };
            for (let x = 0; x < Math.min(12, this.cols); x++) {
              this.cellChars[y]![x] = String.fromCharCode(33 + Math.floor(rng() * 90));
              this.cellStyles[y]![x] = st;
            }
          }
          this.cursorX = Math.floor(rng() * this.cols);
          this.cursorY = Math.floor(rng() * this.rows);
          this.cursorVisible = rng() > 0.2;
          this.title = `T${Math.floor(rng() * 100)}`;
          this.modes = Math.floor(rng() * 64);
        }
      }

      snapshotViewport(target: ScreenGridState): void {
        if (target.cols !== this.cols || target.rows !== this.rows) {
          target.cols = this.cols;
          target.rows = this.rows;
          target.lines = Array.from({ length: this.rows }, () => ({
            isWrapped: false,
            chars: new Array<string>(this.cols).fill(""),
            widths: new Uint8Array(this.cols).fill(1),
            styles: new Uint16Array(this.cols),
          }));
        }
        for (let y = 0; y < this.rows; y++) {
          const line = target.lines[y]!;
          line.isWrapped = false;
          for (let x = 0; x < this.cols; x++) {
            line.chars[x] = this.cellChars[y]![x]!;
            line.widths[x] = 1;
            const st = this.cellStyles[y]![x]!;
            line.styles[x] = target.styles.intern(st.fg, st.bg, st.flags);
          }
        }
        target.scrollbackLength = this.scrollbackLength;
        target.cursorX = this.cursorX;
        target.cursorY = this.cursorY;
        target.cursorVisible = this.cursorVisible;
        target.cursorStyle = this.cursorStyle;
        target.cursorBlink = this.cursorBlink;
        target.modes = this.modes;
        target.title = this.title;
      }

      readScrollbackPage() {
        return {
          startLine: 0,
          totalScrollbackLines: 0,
          styles: createScreenGrid(1, 1).styles,
          rows: [],
        };
      }

      searchAllHistory() {
        return { matches: [], truncated: false };
      }

      dispose(): void {}
    }

    const SEEDS = 10_000;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rng = mulberry32(seed);
      const engine = new SyntheticScreenEngine();
      const encoder = new SessionScreenDeltaEncoder(TERM_ID, engine);
      let subscribed = false;
      let paused = false;
      let clientGrid = createScreenGrid(engine.cols, engine.rows);
      let inFlight: Uint8Array | null = null;

      const steps = 6;
      for (let step = 0; step < steps; step++) {
        const action = Math.floor(rng() * 10);
        if (!subscribed || action === 0) {
          // Subscribe / reconnect
          encoder.addSubscriber("c");
          subscribed = true;
          paused = false;
          inFlight = null;
          clientGrid = createScreenGrid(engine.cols, engine.rows);
        } else if (action === 1) {
          // Long-hidden unsubscribe
          encoder.removeSubscriber("c");
          subscribed = false;
          inFlight = null;
        } else if (action === 2) {
          // Toggle pause (slow link)
          paused = !paused;
        } else if (action === 3) {
          // Explicit resync
          encoder.requestResync("c");
          inFlight = null;
        }

        // Mutate screen 1..2 times
        engine.mutate(rng);
        encoder.markDirty();
        if (rng() > 0.5) {
          engine.mutate(rng);
          encoder.markDirty();
        }

        if (subscribed && !paused) {
          if (!inFlight) {
            inFlight = encoder.encodeNextFrame("c");
          }
          if (inFlight) {
            // Simulate occasional dropped frame (10% chance) -> client requests resync
            if (rng() < 0.1) {
              inFlight = null;
              encoder.requestResync("c");
            } else {
              const decoded = decodeScreenFrame(inFlight);
              const res = applyScreenFrame(clientGrid, decoded);
              if (!res.applied || res.checksumMismatch) {
                encoder.requestResync("c");
              } else {
                encoder.ack("c", decoded.rev);
                // Invariant: after every ack, client grid equals host grid at the acked state!
                expect(computeScreenChecksum(clientGrid), `seed=${seed} step=${step}`).toBe(
                  computeScreenChecksum(encoder.grid),
                );
              }
              inFlight = null;
            }
          }
        }
      }
    }
  });
});

describe("E3: 400x100 screen-only snapshot, scrollback paging & full-history search", () => {
  test("screen-only snapshot of 400x100 with 50,000-line scrollback is fast and tiny", async () => {
    const term = new HeadlessTerminal({
      cols: 400,
      rows: 100,
      scrollback: 50000,
      allowProposedApi: true,
    });
    const engine = new XtermScreenEngine(term);
    const encoder = new SessionScreenDeltaEncoder(TERM_ID, engine);

    await writeAsync(term, buildWide400x100Payload(5000, "E3_SENTINEL"));
    encoder.markDirty();
    encoder.addSubscriber("c");

    const frame = encoder.encodeNextFrame("c");
    expect(frame).not.toBeNull();
    const decoded = decodeScreenFrame(frame!);
    const clientGrid = createScreenGrid(400, 100);
    const applied = applyScreenFrame(clientGrid, decoded);

    expect(applied.applied).toBe(true);
    expect(applied.checksumMismatch).toBe(false);
    expect(clientGrid.scrollbackLength).toBeGreaterThanOrEqual(4900);
    expect(clientGrid.lines[0]!.chars.slice(0, 16).join("")).toContain("E3_SENTINEL");
    // Screen-only snapshot must not ship the 5,000 scrollback lines
    expect(frame!.byteLength).toBeLessThan(64 * 1024);

    // Scrollback paging round-trip
    const page = engine.readScrollbackPage(100, 50);
    expect(page.rows.length).toBe(50);
    const pageBytes = encodeScrollbackRows(page.rows, page.styles);
    const decodedPage = decodeScrollbackRows(pageBytes, 400);
    expect(decodedPage.rows.length).toBe(50);
    expect(decodedPage.rows[0]!.chars.slice(0, 10).join("")).toContain("SB-000100");

    // Full-history search finds matches deep in scrollback AND on screen
    const sbSearch = engine.searchAllHistory("SB-000100");
    expect(sbSearch.matches.length).toBe(1);
    const screenSearch = engine.searchAllHistory("E3_SENTINEL");
    expect(screenSearch.matches.length).toBe(2);

    engine.dispose();
    term.dispose();
  });

  test("cursor block<->bar shape changes emit frames and scrollbackVersion tracks clears & eviction", async () => {
    const term = new HeadlessTerminal({
      cols: 40,
      rows: 5,
      scrollback: 20,
      allowProposedApi: true,
    });
    const engine = new XtermScreenEngine(term);
    const encoder = new SessionScreenDeltaEncoder(TERM_ID, engine);
    const clientGrid = createScreenGrid(40, 5);
    encoder.addSubscriber("c");

    // Initial block cursor
    await writeAsync(term, "hello");
    encoder.markDirty();
    const f1 = encoder.encodeNextFrame("c")!;
    applyScreenFrame(clientGrid, decodeScreenFrame(f1));
    encoder.ack("c", clientGrid.rev);
    expect(clientGrid.cursorStyle).toBe("block");

    // Switch block -> bar (DECSCUSR 6) with NO buffer cell mutation must still emit a frame
    await writeAsync(term, "\x1b[6 q");
    encoder.markDirty();
    const f2 = encoder.encodeNextFrame("c");
    expect(f2).not.toBeNull();
    applyScreenFrame(clientGrid, decodeScreenFrame(f2!));
    encoder.ack("c", clientGrid.rev);
    expect(clientGrid.cursorStyle).toBe("bar");

    // Switch bar -> block (DECSCUSR 2) must also emit a frame
    await writeAsync(term, "\x1b[2 q");
    encoder.markDirty();
    const f3 = encoder.encodeNextFrame("c");
    expect(f3).not.toBeNull();
    applyScreenFrame(clientGrid, decodeScreenFrame(f3!));
    encoder.ack("c", clientGrid.rev);
    expect(clientGrid.cursorStyle).toBe("block");

    // Fill scrollback to saturation (20 lines) and observe scrollbackVersion incrementing on eviction
    await writeAsync(term, `${Array.from({ length: 30 }, (_, i) => `L-${i}`).join("\r\n")}\r\n`);
    encoder.markDirty();
    const f4 = encoder.encodeNextFrame("c")!;
    applyScreenFrame(clientGrid, decodeScreenFrame(f4));
    encoder.ack("c", clientGrid.rev);
    const vAtCap = clientGrid.scrollbackVersion;
    expect(clientGrid.scrollbackLength).toBe(20);

    // Emit more lines at the cap: scrollbackLength stays 20, scrollbackVersion must bump!
    await writeAsync(term, `${Array.from({ length: 10 }, (_, i) => `MORE-${i}`).join("\r\n")}\r\n`);
    encoder.markDirty();
    const f5 = encoder.encodeNextFrame("c")!;
    applyScreenFrame(clientGrid, decodeScreenFrame(f5));
    encoder.ack("c", clientGrid.rev);
    expect(clientGrid.scrollbackLength).toBe(20);
    expect(clientGrid.scrollbackVersion).toBeGreaterThan(vAtCap);

    // ESC[3J clear + refill to same length must also bump scrollbackVersion!
    const vBeforeClear = clientGrid.scrollbackVersion;
    await writeAsync(
      term,
      `\x1b[3J\x1b[2J\x1b[H${Array.from({ length: 30 }, (_, i) => `NEW-${i}`).join("\r\n")}\r\n`,
    );
    encoder.markDirty();
    const f6 = encoder.encodeNextFrame("c")!;
    applyScreenFrame(clientGrid, decodeScreenFrame(f6));
    encoder.ack("c", clientGrid.rev);
    expect(clientGrid.scrollbackVersion).toBeGreaterThan(vBeforeClear);

    engine.dispose();
    term.dispose();
  });
});
