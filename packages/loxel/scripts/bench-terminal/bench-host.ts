/**
 * The benchmark's terminal host: the real host service and sessions, with programs that replay
 * recordings instead of processes on PTYs. macOS caps PTYs at 511, below the thousand sessions the
 * benchmark opens, and a scripted program can print exactly what a measurement waits for.
 *
 * It is started before the app with the app's own build ID, so the server finds it at startup and
 * spawns every terminal in it. The benchmark drives it over HTTP on a Unix socket (bench-host-api.ts).
 */
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

import type { Terminal } from "@xterm/headless";

import { TERMINAL_HOST_PROTOCOL } from "../../src/api/terminal-host-protocol-version";
import { ensurePrivateDir } from "../../src/socket-paths";
import { hostEntryPath, hostSocketPath } from "../../src/terminal-host/host-files";
import { HostLog } from "../../src/terminal-host/host-log";
import { TerminalHostService } from "../../src/terminal-host/host-service";
import { InProcessTerminalHost } from "../../src/terminal-host/in-process-terminal-host";
import type {
  SessionProgram,
  SessionProgramRequest,
} from "../../src/terminal-host/terminal-session";
import {
  type DrawSpec,
  HostCommandSchema,
  type HostScreen,
  type HostStats,
  type PlaySpec,
} from "./bench-host-api";
import { patternLine } from "./pattern";
import { loadRecordings, type Recording } from "./recording";
import { isSynthetic, type SyntheticName, syntheticRecording } from "./synthetic";

const { values } = parseArgs({
  options: {
    "run-dir": { type: "string" },
    "socket-dir": { type: "string" },
    "host-id": { type: "string" },
    "log-file": { type: "string" },
    "build-id": { type: "string" },
    control: { type: "string" },
  },
});
function required(name: keyof typeof values): string {
  const value = values[name];
  if (!value) throw new Error(`bench-host needs --${name}`);
  return value;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const recordings = new Map(loadRecordings().map((recording) => [recording.name, recording]));
const synthetic = new Map<string, Recording>();
function syntheticLoad(name: SyntheticName, cols: number, rows: number): Recording {
  const key = `${name}:${cols}x${rows}`;
  const load = synthetic.get(key) ?? syntheticRecording(name, cols, rows);
  synthetic.set(key, load);
  return load;
}
/** Ends a loop of a recording without clearing the scrollback. */
const BETWEEN_LOOPS = textEncoder.encode("\x1b[!p\x1b[?1049l\x1b[?2026l\x1b[0m\r\n");
/** Not a real process number, so nothing Loxel signals or lists can match it. */
let nextPid = 100_000_000;

interface Playback {
  recording: Recording;
  spec: PlaySpec;
  /** Index of the next chunk. */
  next: number;
  /** When the next chunk is due, on `performance.now()`'s clock. */
  dueAt: number;
}

class ReplayProgram implements SessionProgram {
  readonly pid = nextPid++;
  private readonly exit = Promise.withResolvers<number>();
  readonly exited = this.exit.promise;
  private playback: Playback | null = null;
  echo = false;
  resizeReply = false;
  bytes = 0;
  /** How often it was given another size. */
  resizes = 0;
  resizedAt = 0;
  private drawing: DrawSpec | null = null;
  private redraw: Timer | null = null;
  /** What was typed into it since `take-input`. */
  input = "";
  size: { cols: number; rows: number };

  constructor(private readonly request: SessionProgramRequest) {
    this.size = { cols: request.cols, rows: request.rows };
    queueMicrotask(() => this.emit(textEncoder.encode("bench $ ")));
  }

  emit(data: Uint8Array): void {
    this.bytes += data.byteLength;
    this.request.onData(data);
  }

  write(data: Uint8Array): void {
    this.input += textDecoder.decode(data);
    if (this.echo) this.emit(data.slice());
  }

  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
    this.resizes++;
    this.resizedAt = performance.timeOrigin + performance.now();
    if (this.drawing) this.drawAfterResize(this.drawing);
    if (this.resizeReply) {
      this.emit(textEncoder.encode(`\x1b[2J\x1b[HSIZE ${this.resizes} END`));
    }
  }

  draw(spec: DrawSpec | null): void {
    if (this.redraw) clearTimeout(this.redraw);
    if (this.drawing && !spec) {
      const leave = this.drawing.isAlternate ? "\x1b[?1049l" : "\x1b[2J\x1b[H";
      this.emit(textEncoder.encode(`${leave}\x1b[?25h`));
    }
    this.drawing = spec;
    if (!spec) return;
    this.emit(textEncoder.encode(`${spec.isAlternate ? "\x1b[?1049h" : ""}\x1b[?25l`));
    this.emit(textEncoder.encode("\x1b[2J"));
    this.drawScreen();
  }

  private drawScreen(): void {
    const { cols, rows } = this.size;
    const lines = Array.from({ length: rows }, (_, row) => patternLine(row, cols));
    this.emit(textEncoder.encode(`\x1b[H${lines.join("\r\n")}`));
  }

  /** As a program does that is told of each resize, and answers the last. */
  private drawAfterResize({ delayMs, gapMs }: DrawSpec): void {
    this.redraw ??= setTimeout(() => {
      this.redraw = null;
      this.emit(textEncoder.encode("\x1b[2J\x1b[H"));
      setTimeout(() => this.drawScreen(), gapMs);
    }, delayMs);
  }

  hangUp(): void {
    if (this.redraw) clearTimeout(this.redraw);
    this.playback = null;
    this.exit.resolve(0);
    programs.delete(this.id);
  }

  end(exitCode: number): void {
    this.playback = null;
    this.exit.resolve(exitCode);
  }

  get id(): string {
    return this.request.env.LOXEL_TERMINAL_ID ?? "";
  }

  play(spec: PlaySpec | null): void {
    if (spec === null) {
      this.playback = null;
      return;
    }
    const { recording: name } = spec;
    const recording = isSynthetic(name)
      ? syntheticLoad(name, this.size.cols, this.size.rows)
      : recordings.get(name);
    if (!recording) throw new Error(`No recording named ${spec.recording}`);
    const next = Math.floor(recording.chunks.length * (spec.startAt ?? 0));
    this.playback = { recording, spec, next, dueAt: performance.now() };
  }

  /** Print every chunk that is due. */
  tick(now: number): void {
    const { playback } = this;
    if (!playback) return;
    const { recording, spec } = playback;
    while (this.playback === playback && playback.dueAt <= now) {
      const chunk = recording.chunks[playback.next];
      if (!chunk) {
        if (!spec.loop) {
          this.playback = null;
          return;
        }
        this.emit(BETWEEN_LOOPS);
        playback.next = 0;
        playback.dueAt += spec.maxGapMs ?? 16;
        continue;
      }
      this.emit(chunk.data.slice());
      playback.next++;
      const following = recording.chunks[playback.next];
      const gap = following ? (following.at - chunk.at) / spec.speed : 0;
      playback.dueAt += Math.min(gap, spec.maxGapMs ?? Infinity);
    }
  }
}

const programs = new Map<string, ReplayProgram>();
const startProgram = (request: SessionProgramRequest): SessionProgram => {
  const program = new ReplayProgram(request);
  programs.set(program.id, program);
  return program;
};

const hostLog = new HostLog(required("log-file"));
const log = hostLog.logger({ hostId: required("host-id") });
const host = new InProcessTerminalHost({ log, startProgram });
const socketPath = hostSocketPath(required("socket-dir"), required("host-id"));
const entryPath = hostEntryPath(required("run-dir"), required("host-id"));
const service = new TerminalHostService({
  host,
  hostBuildId: required("build-id"),
  log,
  setLogForward: (forward) => hostLog.setForward(forward),
  onDone: () => exit(),
});

function exit(): never {
  service.close();
  for (const path of [socketPath, entryPath, required("control")]) rmSync(path, { force: true });
  process.exit(0);
}
process.on("SIGTERM", exit);
process.on("SIGINT", exit);

/** The screen of a session's emulator, read past the session: nothing else is to say what it is. */
function screenOf(id: string): HostScreen {
  const { sessions } = host as unknown as {
    sessions: Map<string, { session: { emulator: Terminal } }>;
  };
  const emulator = sessions.get(id)?.session.emulator;
  if (!emulator) throw new Error(`No session ${id}`);
  const { active } = emulator.buffer;
  const rows = Array.from(
    { length: emulator.rows },
    // Lines can keep cells past the last column after the terminal got narrower.
    (_, row) => active.getLine(active.baseY + row)?.translateToString(true, 0, emulator.cols) ?? "",
  );
  return { rows, cursor: `${active.cursorX},${active.cursorY}` };
}

/** How late the ticks ran, which says whether the host kept up with the load. */
let latestTickMs = 0;
let lastTick = performance.now();
setInterval(() => {
  const now = performance.now();
  latestTickMs = Math.max(latestTickMs, now - lastTick);
  lastTick = now;
  for (const program of programs.values()) program.tick(now);
}, 4);

function stats(): HostStats {
  const { user, system } = process.cpuUsage();
  const longestTickMs = latestTickMs;
  latestTickMs = 0;
  return {
    pid: process.pid,
    cpuMs: (user + system) / 1000,
    rssBytes: process.memoryUsage.rss(),
    longestTickMs,
    sessions: Object.fromEntries(
      [...programs].map(([id, { bytes, resizes, resizedAt, size }]) => [
        id,
        { bytes, resizes, resizedAt, ...size },
      ]),
    ),
  };
}

Bun.serve({
  unix: required("control"),
  fetch: async (request) => {
    const command = HostCommandSchema.parse(await request.json());
    switch (command.type) {
      case "stats":
        return Response.json(stats());
      case "play":
        for (const id of command.ids) programs.get(id)?.play(command.spec);
        break;
      case "emit":
        for (const id of command.ids) programs.get(id)?.emit(textEncoder.encode(command.data));
        return Response.json(performance.timeOrigin + performance.now());
      case "resize-reply":
        for (const id of command.ids) {
          const program = programs.get(id);
          if (program) program.resizeReply = command.on;
        }
        break;
      case "draw":
        for (const id of command.ids) programs.get(id)?.draw(command.spec);
        break;
      case "echo":
        for (const id of command.ids) {
          const program = programs.get(id);
          if (program) program.echo = command.on;
        }
        break;
      case "take-input":
        return Response.json(
          command.ids.map((id) => {
            const program = programs.get(id);
            const input = program?.input ?? "";
            if (program) program.input = "";
            return input;
          }),
        );
      case "screen":
        return Response.json(command.ids.map(screenOf));
      case "end":
        for (const id of command.ids) programs.get(id)?.end(command.exitCode);
        break;
      default:
        command satisfies never;
    }
    return Response.json(command.ids.filter((id) => programs.has(id)));
  },
});

ensurePrivateDir(required("run-dir"));
await service.listen(socketPath);
chmodSync(socketPath, 0o600);
writeFileSync(
  entryPath,
  JSON.stringify({
    pid: process.pid,
    build: required("build-id"),
    protocol: TERMINAL_HOST_PROTOCOL,
    socket: socketPath,
  }),
  { mode: 0o600 },
);
console.log("ready");
