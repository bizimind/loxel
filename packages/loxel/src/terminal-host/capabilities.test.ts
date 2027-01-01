/**
 * The capability path, with `foregroundProcess` as its first capability: a server uses a
 * capability's messages only with a host that advertises it too, in both directions of a version
 * skew, and the host implements what it advertises.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { type Server, type Socket, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { createNoopLogger } from "@/api/log-entry-model";
import { TERMINAL_HOST_PROTOCOL } from "@/api/terminal-host-protocol-version";
import { NO_PROCESS } from "@/test/no-process";
import { until } from "@/test/until";

import { openHostConnection } from "./host-connection";
import { TerminalHostService } from "./host-service";
import { InProcessTerminalHost } from "./in-process-terminal-host";
import type { InitializeMessage, InitializeResult } from "./protocol";
import {
  HostLogLevelSchema,
  HostMessageSchema,
  TERMINAL_HOST_CAPABILITIES,
  compatibility,
  sharedCapabilities,
} from "./protocol";
import { FrameReader, encodeJsonFrame } from "./protocol-framing";
import { SocketTerminalHost } from "./socket-terminal-host";
import type { ForegroundProcesses, TerminalHostEvent, TerminalSpawnRequest } from "./terminal-host";

const INITIALIZE: InitializeMessage = {
  type: "initialize",
  protocol: TERMINAL_HOST_PROTOCOL,
  build: "test",
  capabilities: [...TERMINAL_HOST_CAPABILITIES],
};

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function socketPathInTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "thc-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "host.sock");
}

/**
 * A host of another version, as a bare socket: it answers `initialize` with `hello`, a
 * `foreground_processes` request with `foreground`, a spawn with its session and a `list` with no
 * session, and records every message it gets.
 */
async function startFakeHost(
  hello: Omit<InitializeResult, "type">,
  foreground: ForegroundProcesses = {},
  /** Sent right after its `initialize_result`. */
  afterHello: object[] = [],
) {
  const socketPath = socketPathInTempDir();
  const received: { type: string }[] = [];
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const reader = new FrameReader();
    const answer = (requestId: unknown, value: unknown) =>
      socket.write(encodeJsonFrame({ type: "result", requestId, value }));
    socket.on("data", (chunk: Buffer) => {
      for (const body of reader.push(chunk)) {
        if (body.kind !== "json") continue;
        const message = body.value as {
          type: string;
          requestId?: number;
          request?: TerminalSpawnRequest;
        };
        received.push(message);
        if (message.type === "initialize") {
          socket.write(encodeJsonFrame({ type: "initialize_result", ...hello }));
          for (const message of afterHello) socket.write(encodeJsonFrame(message));
        } else if (message.type === "foreground_processes") {
          answer(message.requestId, foreground);
        } else if (message.type === "spawn" && message.request) {
          const { id, epoch, cols, rows, meta } = message.request;
          answer(message.requestId, { id, epoch, offset: 0, pid: NO_PROCESS, cols, rows, meta });
        } else if (message.type === "list") {
          answer(message.requestId, []);
        }
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(socketPath, resolve);
  });
  cleanups.push(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  /** Close every connection, as a blip would. */
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  return { socketPath, received, cut };
}

/** A host service in this process, as the host process runs one. */
async function startService() {
  const socketPath = socketPathInTempDir();
  const host = new InProcessTerminalHost({ log: createNoopLogger() });
  const service = new TerminalHostService({
    host,
    hostBuildId: "current",
    log: createNoopLogger(),
    setLogForward: () => {},
    onDone: () => {},
  });
  await service.listen(socketPath);
  cleanups.push(() => {
    host.destroyAll();
    service.close();
  });
  return { socketPath, host };
}

/** Connect as a server; `events` gets every event, from the first one the host sends on. */
async function connect(
  socketPath: string,
  initialize: InitializeMessage = INITIALIZE,
  events: TerminalHostEvent[] = [],
): Promise<SocketTerminalHost> {
  const connection = openHostConnection(socketPath, initialize);
  const client = new SocketTerminalHost(
    { hostId: "abcdef01", socketPath, initialize, log: createNoopLogger() },
    connection,
  );
  client.onEvent((event) => events.push(event));
  cleanups.push(() => client.drop());
  // The client took the connection in its own callback on it, registered first, so it ran first.
  await connection;
  return client;
}

describe("capabilities", () => {
  test("an older host without the capability is never sent its messages", async () => {
    const older = await startFakeHost({
      protocol: "1.0.0",
      hostBuildId: "older",
      pid: process.pid,
      capabilities: [],
    });
    const client = await connect(older.socketPath);

    expect(client.supports("foregroundProcess")).toBe(false);
    // The caller falls back: nothing is known about the host's sessions.
    expect(await client.foregroundProcesses()).toEqual({});
    expect(older.received.map((message) => message.type)).toEqual(["initialize"]);
  });

  test("a newer host's capabilities this server does not know go unused", async () => {
    const id = crypto.randomUUID();
    const hello = {
      protocol: "1.7.0",
      hostBuildId: "newer",
      pid: process.pid,
      capabilities: [...TERMINAL_HOST_CAPABILITIES, "teleport"],
    };
    expect(compatibility(hello, INITIALIZE)).toMatchObject({
      status: "degraded",
      unshared: ["teleport"],
    });
    expect([...sharedCapabilities(hello, INITIALIZE)]).toEqual([...TERMINAL_HOST_CAPABILITIES]);

    const newer = await startFakeHost(hello, { [id]: "vim" });
    const client = await connect(newer.socketPath);
    expect(client.supports("foregroundProcess")).toBe(true);
    expect(await client.foregroundProcesses()).toEqual({ [id]: "vim" });
  });

  test("a server without the capability does not use it with a host that has it", () => {
    const host = {
      protocol: TERMINAL_HOST_PROTOCOL,
      capabilities: [...TERMINAL_HOST_CAPABILITIES],
    };
    expect(sharedCapabilities(host, { protocol: "1.0.0", capabilities: [] }).size).toBe(0);
    expect(
      sharedCapabilities({ protocol: "2.0.0", capabilities: ["foregroundProcess"] }, host).size,
    ).toBe(0);
  });
});

describe("foregroundProcess", () => {
  function shell(): TerminalSpawnRequest {
    return {
      id: crypto.randomUUID(),
      epoch: crypto.randomUUID(),
      // Interactive, so the shell runs each command as a job in its own foreground group.
      argv: ["/bin/sh", "-i"],
      cwd: "/tmp",
      env: { PATH: "/usr/bin:/bin", TERM: "xterm-256color", PS1: "$ " },
      cols: 80,
      rows: 24,
      scrollbackLines: 100,
      meta: {},
    };
  }

  /** Ask until `done` holds: the shell starts the program on its own time. */
  async function foregroundUntil(
    read: () => Promise<ForegroundProcesses>,
    done: (programs: ForegroundProcesses) => boolean,
  ): Promise<ForegroundProcesses> {
    const deadline = Date.now() + 5000;
    for (;;) {
      const programs = await read();
      if (done(programs)) return programs;
      if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(programs)}`);
      await Bun.sleep(20);
    }
  }

  test("the host names a session's foreground program, and null at the shell's prompt", async () => {
    const socketPath = socketPathInTempDir();
    const host = new InProcessTerminalHost({ log: createNoopLogger() });
    const service = new TerminalHostService({
      host,
      hostBuildId: "current",
      log: createNoopLogger(),
      setLogForward: () => {},
      onDone: () => {},
    });
    await service.listen(socketPath);
    cleanups.push(() => {
      for (const id of host.sessionIds()) host.destroy(id);
      service.close();
    });
    const client = await connect(socketPath);
    expect(client.supports("foregroundProcess")).toBe(true);

    const atPrompt = shell();
    const busy = shell();
    // The shell replaced by the program: the session's own process, but no longer the shell.
    const execed = shell();
    for (const request of [atPrompt, busy, execed]) await client.spawn(request);
    client.write(busy.id, new TextEncoder().encode("sleep 30\n"));
    client.write(execed.id, new TextEncoder().encode("exec sleep 30\n"));

    const programs = await foregroundUntil(
      () => client.foregroundProcesses(),
      (found) => found[busy.id] === "sleep" && found[execed.id] === "sleep",
    );
    expect(programs[atPrompt.id]).toBeNull();
  });

  test("a host's handshake says how many sessions it runs", async () => {
    const socketPath = socketPathInTempDir();
    const host = new InProcessTerminalHost({ log: createNoopLogger() });
    const service = new TerminalHostService({
      host,
      hostBuildId: "current",
      log: createNoopLogger(),
      setLogForward: () => {},
      onDone: () => {},
    });
    await service.listen(socketPath);
    cleanups.push(() => {
      for (const id of host.sessionIds()) host.destroy(id);
      service.close();
    });
    await host.spawn(shell());
    const connection = await openHostConnection(socketPath, INITIALIZE);
    cleanups.push(() => connection.destroy());
    expect(connection.result.sessions).toBe(1);
  });

  test("a 1.0.0 host's handshake, without a session count, still parses", async () => {
    const older = await startFakeHost({
      protocol: "1.0.0",
      hostBuildId: "older",
      pid: process.pid,
      capabilities: [],
    });
    const client = await connect(older.socketPath);
    expect(client.initializeResult).toMatchObject({ protocol: "1.0.0" });
    expect(client.initializeResult?.sessions).toBeUndefined();
  });
});

describe("endedSessions", () => {
  const spawnRequest = (script: string): TerminalSpawnRequest => ({
    id: crypto.randomUUID(),
    epoch: crypto.randomUUID(),
    argv: ["/bin/sh", "-c", script],
    cwd: "/tmp",
    env: { PATH: "/usr/bin:/bin" },
    cols: 80,
    rows: 24,
    scrollbackLines: 100,
    meta: {},
  });

  test("with an older host, a session that ended during a reconnect is lost, its code unknown", async () => {
    const older = await startFakeHost({
      protocol: "1.1.0",
      hostBuildId: "older",
      pid: process.pid,
      capabilities: ["foregroundProcess"],
    });
    const client = await connect(older.socketPath);
    expect(client.supports("endedSessions")).toBe(false);
    const events: TerminalHostEvent[] = [];
    client.onEvent((event) => events.push(event));
    const spawned = spawnRequest("exit 3");
    await client.spawn(spawned);

    // The connection drops; the older host forgets the session that ends meanwhile.
    older.cut();
    await until(() => events.length > 0);
    expect(events).toEqual([
      { type: "lost", id: spawned.id, epoch: spawned.epoch, reason: "exit_unknown" },
    ]);
  });

  test("an older server gets the notifications raised without it, but not the ended sessions", async () => {
    const { socketPath, host } = await startService();
    // No server yet: the session ends, and its notification is queued, for the next one.
    const raised: TerminalHostEvent[] = [];
    host.onEvent((event) => raised.push(event));
    const ended = await host.spawn(spawnRequest("printf '\\033]9;done\\007'; exit 3"));
    await until(() => raised.length > 0 && host.endedSessionCount === 1);

    const olderServer: InitializeMessage = {
      ...INITIALIZE,
      protocol: "1.1.0",
      capabilities: ["foregroundProcess"],
    };
    const events: TerminalHostEvent[] = [];
    const client = await connect(socketPath, olderServer, events);
    // Answered after anything the host sent on connecting.
    expect(await client.list()).toEqual([]);
    expect(events).toEqual([
      { type: "osc", id: ended.id, epoch: ended.epoch, code: 9, data: "done" },
    ]);
    expect(host.endedSessionCount).toBe(0);
  });
});

describe("log categories (1.3.0)", () => {
  function recorder() {
    const lines: string[] = [];
    const log = { ...createNoopLogger(), debug: (msg: string) => lines.push(msg) };
    const self = { ...log, with: () => self };
    return { log: self, lines };
  }

  async function logsOf(protocol: string, messages: object[]) {
    const host = await startFakeHost(
      { protocol, hostBuildId: "other", pid: process.pid, capabilities: [] },
      {},
      messages,
    );
    const terminal = recorder();
    const perf = recorder();
    const socketPath = host.socketPath;
    const connection = openHostConnection(socketPath, INITIALIZE);
    const client = new SocketTerminalHost(
      {
        hostId: "abcdef01",
        socketPath,
        initialize: INITIALIZE,
        log: terminal.log,
        perfLog: perf.log,
      },
      connection,
    );
    cleanups.push(() => client.drop());
    await connection;
    await until(() => terminal.lines.length + perf.lines.length === messages.length);
    return { terminal: terminal.lines, perf: perf.lines };
  }

  test("a newer host's perf lines go under perf, and a category this server does not know under terminal", async () => {
    expect(
      await logsOf("1.3.0", [
        { type: "log", level: "debug", msg: "terminal host metrics", cat: "perf" },
        { type: "log", level: "debug", msg: "traced", cat: "trace" },
      ]),
    ).toEqual({ terminal: ["traced"], perf: ["terminal host metrics"] });
  });

  test("an older host's lines, which carry no category, go under terminal", async () => {
    expect(await logsOf("1.2.0", [{ type: "log", level: "debug", msg: "older line" }])).toEqual({
      terminal: ["older line"],
      perf: [],
    });
  });

  test("a server from before the category reads a perf line as an ordinary line", () => {
    // `log` as a 1.2.0 server parses it: an object schema, which ignores fields it does not name.
    const before = z.object({
      type: z.literal("log"),
      level: HostLogLevelSchema,
      msg: z.string(),
      ctx: z.record(z.string(), z.unknown()).optional(),
    });
    const line = {
      type: "log",
      level: "debug",
      msg: "terminal host metrics",
      cat: "perf",
    } as const;
    expect(before.safeParse(line).success).toBe(true);
    expect(HostMessageSchema.parse(line)).toEqual(line);
  });
});

describe("screenStream (1.4.0)", () => {
  test("an older host without screenStream is never sent screen_* messages and returns null", async () => {
    const older = await startFakeHost({
      protocol: "1.3.0",
      hostBuildId: "older",
      pid: process.pid,
      capabilities: ["foregroundProcess", "endedSessions"],
    });
    const client = await connect(older.socketPath);
    expect(client.supports("screenStream")).toBe(false);
    const id = crypto.randomUUID();
    client.subscribeScreen(id, "focused", 60);
    client.ackScreen(id, 1);
    client.resyncScreen(id);
    expect(await client.getScrollbackPage(id, 0, 50)).toBeNull();
    expect(await client.searchHistory(id, "hello")).toBeNull();
    expect(older.received.map((m) => m.type)).toEqual(["initialize"]);
  });

  test("a host with screenStream streams binary screen frames, scrollback pages, and search results", async () => {
    const { socketPath } = await startService();
    const events: TerminalHostEvent[] = [];
    const client = await connect(socketPath, INITIALIZE, events);
    expect(client.supports("screenStream")).toBe(true);

    const id = crypto.randomUUID();
    await client.spawn({
      id,
      epoch: crypto.randomUUID(),
      argv: ["/bin/sh", "-c", "printf 'SCREEN_HELLO_140\\r\\n'; sleep 5"],
      cwd: "/tmp",
      env: { PATH: "/usr/bin:/bin", TERM: "xterm-256color" },
      cols: 80,
      rows: 24,
      scrollbackLines: 1000,
      meta: {},
    });

    client.subscribeScreen(id, "focused", 60);
    await until(() => events.some((e) => e.type === "screen_frame" && e.id === id));

    const search = await client.searchHistory(id, "SCREEN_HELLO_140");
    expect(search?.matches.length).toBeGreaterThanOrEqual(1);

    const page = await client.getScrollbackPage(id, 0, 10);
    expect(page?.id).toBe(id);

    // Switching to long_hidden stops screen frames
    client.subscribeScreen(id, "long_hidden", 0);
    client.destroy(id);
  });
});
