/**
 * One terminal session: a PTY-backed program plus a headless xterm that is the source of truth for
 * the screen, scrollback, size and modes. A client attaches to receive either a snapshot of that
 * emulator or, if its own xterm is still current, the output it missed, and then the live stream.
 * Raw history is never replayed into a fresh xterm, so terminal queries, bells and notifications in
 * old output never fire a second time. See docs/TERMINALS.md and docs/TERMINAL_HOST.md.
 */
import { SerializeAddon } from "@xterm/addon-serialize";
import { Terminal as HeadlessTerminal } from "@xterm/headless";

import type { ChildLogger } from "@/api/log-entry-model";
import { clampScrollbackLines, clampTerminalSize } from "@/api/terminal-limits";
import type { TerminalState } from "@/api/terminal-stream";
import { BIN_OUTPUT_HEADER_SIZE, encodeOutputFrame } from "@/api/terminal-stream";
import type { TerminalColors } from "@/terminal-screen/palette";

import { terminalColorReply } from "./color-reply";
import { ScreenSource } from "./screen-source";
import { ScreenStream } from "./screen-stream";
import type { TerminalHostEvent } from "./terminal-host";
import { OSC_NOTIFICATION_CODES } from "./terminal-host";

/** Bytes of recent output kept so a reconnecting client can resume without a snapshot. */
export const RESUME_RING_BYTES = 1024 * 1024;
/** Unacknowledged bytes above which output streaming to the client pauses. */
export const FLOW_HIGH_WATER_BYTES = 2 * 1024 * 1024;
/** Unacknowledged bytes below which a paused client is brought back with a snapshot. */
export const FLOW_LOW_WATER_BYTES = 128 * 1024;

/** The events a session sends on its own; its exit goes to `onExit`, for the host to announce. */
export type TerminalSessionEvent = Exclude<
  TerminalHostEvent,
  { type: "exit" | "ended" | "lost" | "unresponsive" }
>;

/** What a session starts, and where its output goes. */
export interface SessionProgramRequest {
  argv: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  cols: number;
  rows: number;
  /** The bytes may be reused once this returns. */
  onData: (data: Uint8Array) => void;
}

/** A session's program and its PTY. */
export interface SessionProgram {
  readonly pid: number;
  /** Resolves with the exit code once the process is gone. */
  readonly exited: Promise<number>;
  write(data: Uint8Array): void;
  resize(cols: number, rows: number): void;
  /** Close the PTY and kill the program, which may already have ended. */
  hangUp(): void;
}

/** Start `argv` on a PTY of its own. */
export function startPtyProgram(request: SessionProgramRequest): SessionProgram {
  const { argv, cwd, env, cols, rows, onData } = request;
  const proc = Bun.spawn([...argv], {
    cwd,
    env,
    terminal: { cols, rows, data: (_terminal, data) => onData(data) },
  });
  return {
    pid: proc.pid,
    exited: proc.exited,
    write: (data) => proc.terminal?.write(data),
    resize: (newCols, newRows) => proc.terminal?.resize(newCols, newRows),
    hangUp: () => {
      try {
        proc.terminal?.close();
        proc.kill();
      } catch {
        // Process may already be dead
      }
    },
  };
}

/** What the process running the sessions provides them. */
export interface TerminalSessionRuntime {
  log: ChildLogger;
  /** Starts each session's program; the benchmark replays recordings here instead. */
  startProgram?: (request: SessionProgramRequest) => SessionProgram;
  /** Wraps each PTY spawn, a synchronous `Bun.spawn`, for the host's spawn accounting. */
  measureSpawn?: <T>(spawn: () => T) => T;
  /** Overrides for tests. */
  resumeRingBytes?: number;
  flowControl?: { highWaterBytes: number; lowWaterBytes: number };
}

export interface TerminalSessionOptions {
  id: string;
  epoch: string;
  argv: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  cols: number;
  rows: number;
  scrollbackLines: number;
  /** See `setReplies`. */
  replyColors?: TerminalColors | undefined;
  runtime: TerminalSessionRuntime;
  emit: (event: TerminalSessionEvent) => void;
  /** The program ended on its own, after any final resync of a paused client. */
  onExit: (exitCode: number) => void;
}

const textEncoder = new TextEncoder();
const NOTHING = new Uint8Array();

/** Identifies one attach of a client, from `TerminalSession.attach()`. */
export type AttachToken = symbol;

/** Handle returned by `OutputRing.pin()`; only its holder can release that pin. */
export interface RingPin {
  readonly offset: number;
}

/**
 * Recent output bytes indexed by absolute stream offset. Chunks are evicted oldest-first once the
 * capacity is exceeded; the newest chunk, and everything at or after the oldest pinned offset, is
 * always retained.
 */
export class OutputRing {
  private chunks: { offset: number; data: Uint8Array }[] = [];
  private bytes = 0;
  private pins = new Set<RingPin>();
  /** Offset of the oldest retained byte. */
  start = 0;
  /** Offset one past the newest byte: the total number of bytes produced. */
  end = 0;

  constructor(private readonly capacity: number) {}

  push(data: Uint8Array): void {
    this.chunks.push({ offset: this.end, data });
    this.end += data.byteLength;
    this.bytes += data.byteLength;
    const pinnedFrom = this.pinnedFrom();
    while (this.bytes > this.capacity && this.chunks.length > 1) {
      const oldest = this.chunks[0]!;
      if (pinnedFrom !== null && oldest.offset + oldest.data.byteLength > pinnedFrom) break;
      this.chunks.shift();
      this.bytes -= oldest.data.byteLength;
      this.start = this.chunks[0]!.offset;
    }
  }

  /**
   * Keep every byte from `offset` on, regardless of capacity, until the returned pin is released.
   * Used while a snapshot at `offset` is being produced so the bytes after it can always be
   * streamed. Pins are independent: overlapping snapshots each hold their own.
   */
  pin(offset: number): RingPin {
    const pin: RingPin = { offset };
    this.pins.add(pin);
    return pin;
  }

  unpin(pin: RingPin): void {
    this.pins.delete(pin);
  }

  /** Oldest pinned offset, or null when nothing is pinned. */
  private pinnedFrom(): number | null {
    let min: number | null = null;
    for (const pin of this.pins) {
      if (min === null || pin.offset < min) min = pin.offset;
    }
    return min;
  }

  /** Every byte from `offset` to the end, or null if any of them has been evicted. */
  readFrom(offset: number): Uint8Array | null {
    if (offset < this.start || offset > this.end) return null;
    const out = new Uint8Array(this.end - offset);
    let pos = 0;
    for (const chunk of this.chunks) {
      const chunkEnd = chunk.offset + chunk.data.byteLength;
      if (chunkEnd <= offset) continue;
      const slice =
        chunk.offset >= offset ? chunk.data : chunk.data.subarray(offset - chunk.offset);
      out.set(slice, pos);
      pos += slice.byteLength;
    }
    return out;
  }
}

export class TerminalSession {
  readonly id: string;
  /** Identifies this spawn; a client may only resume with offsets it got under this epoch. */
  readonly epoch: string;
  cols: number;
  rows: number;
  /** Resolves with the program's exit code once the process is gone. */
  readonly exited: Promise<number>;

  private readonly program: SessionProgram;
  private readonly emulator: HeadlessTerminal;
  private readonly serializer: SerializeAddon;
  /** What reads the emulator's screen, and streams it to the renderers subscribed to it. */
  readonly source: ScreenSource;
  readonly screens: ScreenStream;
  /**
   * The colors to answer the program's queries with, while its renderer leaves that to the host;
   * null while a client that parses the output answers them.
   */
  private replyColors: TerminalColors | null;
  private readonly ring: OutputRing;
  private readonly highWater: number;
  private readonly lowWater: number;
  private readonly log: ChildLogger;

  /** The attached client's attachment, set as soon as `attach()` is called. */
  private attachment: number | null = null;
  /** True once the client has been synced and receives live output. */
  private streaming = false;
  /** Offset of the state message the current sync started from; acks must quote it. */
  private syncOffset = 0;
  /** Resolvers of snapshots still waiting on the emulator; settled with "" on destroy. */
  private pendingSerializes = new Set<(snapshot: string) => void>();
  /** Invalidates in-flight snapshots when the client changes or resyncs. */
  private attachGeneration = 0;
  /** The current client's attach, or its absence: what `isCurrent` compares tokens with. */
  private client: AttachToken = Symbol("attach");
  private unacked = 0;
  private paused = false;
  /** The snapshot sync in flight, if any: the exit waits for it, so it reaches the client last. */
  private snapshotSync: Promise<void> | null = null;
  private disposed = false;
  private emulatorOverflowed = false;

  constructor(private readonly options: TerminalSessionOptions) {
    const { runtime } = options;
    this.id = options.id;
    this.epoch = options.epoch;
    this.log = runtime.log;
    this.replyColors = options.replyColors ?? null;
    const size = clampTerminalSize(options.cols, options.rows);
    this.cols = size.cols;
    this.rows = size.rows;
    this.ring = new OutputRing(runtime.resumeRingBytes ?? RESUME_RING_BYTES);
    this.highWater = runtime.flowControl?.highWaterBytes ?? FLOW_HIGH_WATER_BYTES;
    this.lowWater = runtime.flowControl?.lowWaterBytes ?? FLOW_LOW_WATER_BYTES;

    this.emulator = new HeadlessTerminal({
      cols: size.cols,
      rows: size.rows,
      scrollback: clampScrollbackLines(options.scrollbackLines),
      allowProposedApi: true,
      // As the terminal's that programs know: they can ask.
      cursorBlink: true,
    });
    this.serializer = new SerializeAddon();
    this.emulator.loadAddon(this.serializer);
    this.registerOscHandlers();
    this.emulator.onData((reply) => {
      if (this.replyColors) this.write(textEncoder.encode(reply));
    });
    this.source = new ScreenSource(this.emulator, (index, override) => {
      if (!this.replyColors) return;
      this.write(textEncoder.encode(terminalColorReply(index, override, this.replyColors)));
    });
    this.screens = new ScreenStream(this.source, (_subscription, message) =>
      options.emit({ type: "screen", message }),
    );

    const start = runtime.startProgram ?? startPtyProgram;
    const spawn = () =>
      start({
        argv: options.argv,
        cwd: options.cwd,
        env: options.env,
        cols: size.cols,
        rows: size.rows,
        onData: (data) => this.onPtyData(data),
      });
    try {
      this.program = runtime.measureSpawn ? runtime.measureSpawn(spawn) : spawn();
    } catch (err) {
      this.emulator.dispose();
      throw err;
    }
    this.exited = this.program.exited;
    this.exited
      .then((exitCode) => this.onExited(exitCode))
      .catch((err: unknown) => {
        this.log.error(`Terminal ${this.shortId} exit handling failed`, { error: err });
      });
  }

  get pid(): number {
    return this.program.pid;
  }

  /** Total output bytes produced so far. */
  get outputOffset(): number {
    return this.ring.end;
  }

  get attached(): boolean {
    return this.attachment !== null;
  }

  /** Bytes of output the resume ring holds. */
  get retainedBytes(): number {
    return this.ring.end - this.ring.start;
  }

  /** Lines the emulator holds, scrollback and screen, for the host's perf summary. */
  get bufferLines(): number {
    return this.emulator.buffer.normal.length;
  }

  /**
   * Bind a client under `attachment`. With a `since` point from this epoch still covered by the
   * resume ring, the client keeps its xterm and only receives the bytes it missed; otherwise it gets
   * a snapshot of the emulator. Replaces any previously attached client. The session counts as
   * attached from this call on, even while the snapshot is still being produced. Resolves, once the
   * client is synced or the attach was superseded, to the attach's {@link AttachToken}, which
   * `isCurrent` checks whenever the caller needs to know whether this attach still holds.
   */
  async attach(
    attachment: number,
    since?: { epoch: string; offset: number },
  ): Promise<AttachToken> {
    const token = this.newClient(attachment);
    await this.sync(attachment, since);
    // A flow-control resync started meanwhile is this client's too: settle once it is synced.
    while (this.snapshotSync) await this.snapshotSync.catch(() => {});
    return token;
  }

  /**
   * Whether the attach `token` identifies is still the session's: no attach since (whatever its
   * attachment number, which a caller may send twice), no detach and no destroy.
   */
  isCurrent(token: AttachToken): boolean {
    return token === this.client && !this.disposed;
  }

  /** A new client, or none: every earlier attach's token stops being current. */
  private newClient(attachment: number | null): AttachToken {
    this.attachment = attachment;
    this.client = Symbol("attach");
    return this.client;
  }

  /** Bring the attached client in line, with the missed bytes from `since` or a snapshot. */
  private async sync(attachment: number, since?: { epoch: string; offset: number }): Promise<void> {
    const generation = ++this.attachGeneration;
    this.streaming = false;
    this.unacked = 0;
    this.paused = false;

    if (since && since.epoch === this.epoch) {
      const missed = this.ring.readFrom(since.offset);
      if (missed) {
        this.log.info(
          `Resuming terminal ${this.shortId} from offset ${since.offset} (${missed.byteLength} bytes missed)`,
        );
        this.sendState(attachment, this.state("resume", since.offset));
        this.goLive(since.offset, missed);
        return;
      }
    }

    const sync = this.syncWithSnapshot(attachment, generation).finally(() => {
      if (this.snapshotSync === sync) this.snapshotSync = null;
    });
    this.snapshotSync = sync;
    await sync;
  }

  /** Stop streaming to the attached client. The program keeps running. */
  detach(): void {
    if (this.attachment === null) return;
    this.log.debug(`Detaching terminal ${this.shortId}`);
    this.attachGeneration++;
    this.newClient(null);
    this.streaming = false;
  }

  /** Keyboard input or terminal replies from the client, written to the PTY verbatim. */
  write(data: Uint8Array): void {
    this.program.write(data);
  }

  resize(requestedCols: number, requestedRows: number): void {
    const { cols, rows } = clampTerminalSize(requestedCols, requestedRows);
    if (cols === this.cols && rows === this.rows) return;
    this.cols = cols;
    this.rows = rows;
    this.screens.resizing();
    this.program.resize(cols, rows);
    this.emulator.resize(cols, rows);
    // The lines may have been wrapped anew.
    this.source.renumber();
    this.screens.changed();
  }

  setReplies(colors: TerminalColors | null): void {
    // What was asked until now is for whoever answered until now.
    this.parsePending();
    this.replyColors = colors;
  }

  /** Take in what the emulator has not parsed yet, for whoever is about to read its screen. */
  parsePending(): void {
    if (this.disposed) return;
    try {
      this.source.parse(NOTHING);
    } catch (err) {
      this.noteEmulatorOverflow(err);
    }
    this.screens.changed();
  }

  /** Whether the host answers the program, as it does for a renderer that only gets screens. */
  get answersQueries(): boolean {
    return this.replyColors !== null;
  }

  /** Drop the history and every line of the screen but the cursor's. */
  clear(): void {
    this.parsePending();
    this.emulator.clear();
    this.source.renumber();
    this.screens.changed();
  }

  setScrollbackLines(lines: number): void {
    const clamped = clampScrollbackLines(lines);
    if (this.emulator.options.scrollback !== clamped) this.emulator.options.scrollback = clamped;
  }

  /** Flow control: the client has parsed `bytes` more bytes under the sync at `syncOffset`. */
  ack(syncOffset: number, bytes: number): void {
    if (syncOffset !== this.syncOffset) return;
    this.unacked = Math.max(0, this.unacked - bytes);
    if (!this.paused || this.unacked > this.lowWater || this.attachment === null) return;
    this.log.info(`Terminal ${this.shortId} client caught up, resyncing with a snapshot`);
    void this.sync(this.attachment);
  }

  destroy(): void {
    if (this.disposed) return;
    this.dispose();
    this.hangUp();
  }

  /** Let go of the screen and go silent: all that is left to do is `hangUp`. */
  dispose(): void {
    if (this.disposed) return;
    this.log.debug(`Destroying terminal ${this.shortId}`);
    this.disposed = true;
    this.attachGeneration++;
    this.newClient(null);
    // Snapshots in flight would otherwise await write callbacks that never fire.
    for (const resolve of this.pendingSerializes) resolve("");
    this.pendingSerializes.clear();
    this.screens.dispose();
    this.source.dispose();
    this.emulator.dispose();
  }

  /**
   * Close the PTY and kill the program, keeping the screen and the ring: a session whose program
   * ended can still be attached to, to show what it printed last.
   */
  hangUp(): void {
    this.program.hangUp();
  }

  private get shortId(): string {
    return this.id.slice(0, 8);
  }

  private state(mode: TerminalState["mode"], offset: number, snapshot?: string): TerminalState {
    const base = { id: this.id, epoch: this.epoch, mode, offset, cols: this.cols, rows: this.rows };
    return snapshot === undefined ? base : { ...base, snapshot };
  }

  private sendState(attachment: number, state: TerminalState): void {
    this.options.emit({ type: "state", attachment, state });
  }

  private onPtyData(data: Uint8Array): void {
    // The PTY can deliver a final chunk after destroy(); the emulator is gone by then.
    if (this.disposed) return;
    // Copy: Bun may reuse the read buffer after the callback returns.
    const chunk = new Uint8Array(data);
    const offset = this.ring.end;
    this.ring.push(chunk);
    this.feedEmulator(chunk);

    if (this.attachment === null || !this.streaming || this.paused) return;
    this.forward(offset, chunk);
  }

  /** Send output to the client and account for it against the flow-control budget. */
  private forward(offset: number, data: Uint8Array): void {
    // Encoded once here: the frame goes to the renderer as is, and `data` is a view of it.
    const frame = encodeOutputFrame(this.id, offset, data);
    const payload = frame.subarray(BIN_OUTPUT_HEADER_SIZE);
    // Counted before it is sent: an in-process client can acknowledge it before `emit` returns,
    // and an ack applied first would be lost, pausing a client that keeps up.
    this.unacked += data.byteLength;
    this.options.emit({ type: "output", id: this.id, offset, data: payload, frame });
    if (this.unacked > this.highWater && !this.paused) {
      this.paused = true;
      this.log.info(
        `Terminal ${this.shortId} client is ${this.unacked} bytes behind, pausing output`,
      );
    }
  }

  private feedEmulator(chunk: Uint8Array): void {
    try {
      // Parsed at once for a renderer that watches: the emulator's own queue adds a timer's delay.
      if (this.screens.isWatched) this.source.parse(chunk);
      else this.emulator.write(chunk);
      this.screens.printed();
    } catch (err) {
      // xterm throws once its write queue passes its discard watermark (tens of MB unparsed), and on
      // a few malformed sequences. The screen misses that output; log it once.
      this.noteEmulatorOverflow(err);
    }
  }

  private async syncWithSnapshot(attachment: number, generation: number): Promise<void> {
    // The snapshot reflects the emulator at `offset`. Pin the ring so a flood cannot evict the
    // bytes produced while serializing; they are streamed right after the snapshot.
    const offset = this.ring.end;
    const pin = this.ring.pin(offset);
    try {
      const snapshot = await this.serialize();
      if (generation !== this.attachGeneration || this.disposed) return;
      const produced = this.ring.readFrom(offset);
      if (!produced) throw new Error(`Output at offset ${offset} was evicted while pinned`);
      this.log.info(
        `Attaching terminal ${this.shortId} with a ${snapshot.length}-byte snapshot at offset ${offset}` +
          (produced.byteLength > 0 ? ` (+${produced.byteLength} bytes produced meanwhile)` : ""),
      );
      this.sendState(attachment, this.state("snapshot", offset, snapshot));
      this.goLive(offset, produced);
    } finally {
      this.ring.unpin(pin);
    }
  }

  private goLive(offset: number, pending: Uint8Array): void {
    this.syncOffset = offset;
    if (pending.byteLength > 0) this.forward(offset, pending);
    this.streaming = true;
  }

  /** Serialize the emulator once everything written so far has been parsed. */
  private serialize(): Promise<string> {
    return new Promise((resolve) => {
      this.pendingSerializes.add(resolve);
      try {
        this.emulator.write("", () => {
          this.pendingSerializes.delete(resolve);
          // destroy() already resolved this promise; the disposed emulator must not be read.
          if (this.disposed) return;
          resolve(this.serializer.serialize());
        });
      } catch (err) {
        // The write queue is past xterm's discard watermark (see feedEmulator). Serve the stale
        // screen rather than leave the attach hanging with the session mute.
        this.pendingSerializes.delete(resolve);
        this.noteEmulatorOverflow(err);
        resolve(this.serializer.serialize());
      }
    });
  }

  private noteEmulatorOverflow(err: unknown): void {
    if (this.emulatorOverflowed) return;
    this.emulatorOverflowed = true;
    this.log.warn(`Terminal ${this.shortId} emulator refused output, which the screen misses`, {
      error: err,
    });
  }

  /**
   * Report every notification sequence the emulator parses, raw: the emulator is a real parser,
   * so a sequence split across chunks is seen once, whether or not a client is attached.
   */
  private registerOscHandlers(): void {
    for (const code of OSC_NOTIFICATION_CODES) {
      this.emulator.parser.registerOscHandler(code, (data) => {
        this.options.emit({ type: "osc", id: this.id, epoch: this.epoch, code, data });
        return false;
      });
    }
  }

  private async onExited(exitCode: number): Promise<void> {
    this.log.info(`Terminal ${this.shortId} exited with code ${exitCode}`);
    // A program that exits while a snapshot is being produced (a short command, or a resync) would
    // otherwise get its exit to the client before that snapshot and the output after it.
    while (this.snapshotSync) await this.snapshotSync.catch(() => {});
    // A client may still be behind: this one when paused, or, behind it, one of the server's other
    // clients, while the server acknowledges as far as its fastest one has parsed. Without this
    // final snapshot the tail of the output would be lost to them, since the host may destroy the
    // session (ring and emulator) right after onExit. The server passes it on only to the clients
    // not already at its offset.
    if (this.attachment !== null) await this.sync(this.attachment);
    // Likewise the screen's last change, to the renderers it is streamed to.
    if (this.screens.isWatched) this.parsePending();
    this.screens.flush();
    this.options.onExit(exitCode);
  }
}
