import { afterEach, describe, expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { type Server, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createNoopLogger } from "@/api/log-entry-model";
import { TERMINAL_HOST_PROTOCOL } from "@/api/terminal-host-protocol-version";
import { NO_PROCESS } from "@/test/no-process";
import { until } from "@/test/until";

import { INITIALIZE_TIMEOUT_MS } from "./host-connection";
import { hostBinDir, hostEntryPath, hostLogPath, hostSocketPath } from "./host-files";
import type { HostLaunch } from "./host-launcher";
import { TerminalHostService } from "./host-service";
import { InProcessTerminalHost } from "./in-process-terminal-host";
import { FrameReader, encodeJsonFrame } from "./protocol-framing";
import type { TerminalHostEvent, TerminalSessionInfo, TerminalSpawnRequest } from "./terminal-host";
import { TerminalHostPool } from "./terminal-host-pool";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  jest.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempStateDir() {
  const stateDir = mkdtempSync(join(tmpdir(), "thp-"));
  const runDir = join(stateDir, "run");
  mkdirSync(runDir, { mode: 0o700 });
  cleanups.push(() => rmSync(stateDir, { recursive: true, force: true }));
  return { stateDir, runDir };
}

/** A host of `build` serving in this process at `<runDir>/<hostId>.sock`, as its process would. */
async function startHost(runDir: string, hostId: string, build: string) {
  const host = new InProcessTerminalHost({ log: createNoopLogger() });
  const done: string[] = [];
  const service = new TerminalHostService({
    host,
    hostBuildId: build,
    log: createNoopLogger(),
    setLogForward: () => {},
    onDone: (reason) => done.push(reason),
  });
  const socketPath = hostSocketPath(runDir, hostId);
  await service.listen(socketPath);
  writeFileSync(
    hostEntryPath(runDir, hostId),
    JSON.stringify({ pid: process.pid, build, protocol: "1.0.0", socket: socketPath }),
  );
  /** As the process exiting would: the sessions, socket and entry go. */
  const stop = () => {
    for (const id of host.sessionIds()) host.destroy(id);
    service.close();
    rmSync(socketPath, { force: true });
    rmSync(hostEntryPath(runDir, hostId), { force: true });
  };
  cleanups.push(stop);
  return { host, done, socketPath, stop };
}

/**
 * A host of protocol 2.0.0 at `<runDir>/<hostId>.sock`, which this server cannot talk to: it
 * answers `initialize` (adding `extra` to its answer) and closes on anything else.
 */
async function startIncompatibleHost(
  runDir: string,
  hostId: string,
  extra: { sessions?: number },
): Promise<{ received: string[] }> {
  const received: string[] = [];
  const server: Server = createServer((socket) => {
    const reader = new FrameReader();
    socket.on("data", (chunk: Buffer) => {
      for (const body of reader.push(chunk)) {
        if (body.kind !== "json") continue;
        const { type } = body.value as { type: string };
        received.push(type);
        if (type !== "initialize") {
          socket.end();
          continue;
        }
        socket.write(
          encodeJsonFrame({
            type: "initialize_result",
            protocol: "2.0.0",
            hostBuildId: "future",
            pid: process.pid,
            capabilities: [],
            ...extra,
          }),
        );
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(hostSocketPath(runDir, hostId), resolve);
  });
  cleanups.push(() => {
    server.close();
  });
  return { received };
}

/** A socket at `path` that closes every connection unanswered: a host that runs but does not answer. */
async function startSilentSocket(path: string): Promise<void> {
  const server: Server = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => {
    server.listen(path, resolve);
  });
  cleanups.push(() => {
    server.close();
  });
}

/**
 * A host at `<runDir>/<hostId>.sock` whose entry names a process of its own, which runs but does
 * not answer until `answer()`: then it answers `initialize`, and `list` with `sessions`.
 */
async function startQuietHost(runDir: string, hostId: string, sessions: TerminalSessionInfo[]) {
  const process = Bun.spawn(["sleep", "30"]);
  cleanups.push(() => process.kill());
  const socketPath = hostSocketPath(runDir, hostId);
  const state = { answering: false };
  const connected: (() => void)[] = [];
  const server: Server = createServer((socket) => {
    const reader = new FrameReader();
    // A client that gave up on it closes its end, whatever it was being sent.
    socket.on("error", () => {});
    for (const resolve of connected.splice(0)) resolve();
    socket.on("data", (chunk: Buffer) => {
      if (!state.answering) return;
      for (const body of reader.push(chunk)) {
        if (body.kind !== "json") continue;
        const message = body.value as { type: string; requestId?: number };
        if (message.type === "initialize") {
          socket.write(
            encodeJsonFrame({
              type: "initialize_result",
              protocol: TERMINAL_HOST_PROTOCOL,
              hostBuildId: "current",
              pid: process.pid,
              capabilities: [],
            }),
          );
        }
        if (message.type === "list") {
          socket.write(
            encodeJsonFrame({ type: "result", requestId: message.requestId, value: sessions }),
          );
        }
        if (message.type === "disconnect") socket.end();
      }
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(socketPath, resolve);
  });
  cleanups.push(() => {
    server.close();
  });
  writeFileSync(
    hostEntryPath(runDir, hostId),
    JSON.stringify({ pid: process.pid, build: "current", protocol: "1.0.0", socket: socketPath }),
  );
  return {
    process,
    answer: () => {
      state.answering = true;
    },
    /** Resolves at the next connection to it. */
    nextConnection: () =>
      new Promise<void>((resolve) => {
        connected.push(resolve);
      }),
  };
}

function spawnRequest(script: string): TerminalSpawnRequest {
  return {
    id: crypto.randomUUID(),
    epoch: crypto.randomUUID(),
    argv: ["/bin/sh", "-c", script],
    cwd: "/tmp",
    env: { PATH: "/usr/bin:/bin" },
    cols: 80,
    rows: 24,
    scrollbackLines: 100,
    meta: { worktreePath: "/wt" },
  };
}

function createPool(
  stateDir: string,
  runDir: string,
  launch: (launch: HostLaunch) => Promise<{ pid: number; socketPath: string }> = () =>
    Promise.reject(new Error("no launch expected")),
  log = createNoopLogger(),
) {
  const pool = new TerminalHostPool({
    stateDir,
    runDir,
    socketDir: runDir,
    serverBuild: "test",
    hostBuildId: "current",
    log,
    perfLog: createNoopLogger(),
    launch,
  });
  const events: TerminalHostEvent[] = [];
  pool.onEvent((event) => events.push(event));
  cleanups.push(() => pool.dropAll());
  return { pool, events };
}

async function startPool(pool: TerminalHostPool): Promise<TerminalSessionInfo[]> {
  let adopted: TerminalSessionInfo[] = [];
  await pool.start((sessions) => {
    adopted = sessions;
  });
  return adopted;
}

describe("TerminalHostPool", () => {
  test("adopts a running host of this build and spawns new sessions in it", async () => {
    const { stateDir, runDir } = tempStateDir();
    const running = await startHost(runDir, "aaaaaaaa", "current");
    const survivor = await running.host.spawn(spawnRequest("exec sleep 30"));
    const { pool } = createPool(stateDir, runDir);

    const adopted = await startPool(pool);
    expect(adopted.map((info) => info.id)).toEqual([survivor.id]);

    const spawned = spawnRequest("exec sleep 30");
    await pool.spawn(spawned);
    expect(running.host.sessionIds().sort()).toEqual([survivor.id, spawned.id].sort());
  });

  test("starts a host for this build, and lets an earlier one go once its sessions end", async () => {
    const { stateDir, runDir } = tempStateDir();
    const old = await startHost(runDir, "bbbbbbbb", "older");
    const oldSession = await old.host.spawn(spawnRequest("read line"));
    const launches: HostLaunch[] = [];
    const { pool, events } = createPool(stateDir, runDir, async (launch) => {
      launches.push(launch);
      const started = await startHost(launch.runDir, launch.hostId, launch.hostBuildId);
      return { pid: process.pid, socketPath: started.socketPath };
    });
    await startPool(pool);

    const spawned = spawnRequest("exec sleep 30");
    await pool.spawn(spawned);
    expect(launches.map((launch) => launch.hostBuildId)).toEqual(["current"]);
    expect(old.host.sessionIds()).toEqual([oldSession.id]);
    expect(pool.runsOnOtherBuild(oldSession.id)).toBe(true);
    expect(pool.runsOnOtherBuild(spawned.id)).toBe(false);

    // The earlier generation's last session ends: the pool reports it and lets that host go.
    pool.write(oldSession.id, new TextEncoder().encode("\n"));
    await until(() => old.done.length > 0);
    expect(events).toContainEqual(expect.objectContaining({ type: "exit", id: oldSession.id }));
    expect(old.done).toEqual(["no sessions left"]);
    expect(await pool.list()).toEqual([expect.objectContaining({ id: spawned.id })]);
  });

  test("lets an earlier generation's host with no sessions go at once", async () => {
    const { stateDir, runDir } = tempStateDir();
    const old = await startHost(runDir, "cccccccc", "older");
    const { pool } = createPool(stateDir, runDir);
    await startPool(pool);
    await until(() => old.done.length > 0);
    expect(old.done).toEqual(["no sessions left"]);
  });

  test("removes the entries of hosts that are gone, and ends hosts of another major", async () => {
    const { stateDir, runDir } = tempStateDir();
    // Gone: its process is not running and its socket is gone.
    writeFileSync(
      hostEntryPath(runDir, "dddddddd"),
      JSON.stringify({
        pid: 999_999,
        build: "x",
        protocol: "1.0.0",
        socket: hostSocketPath(runDir, "dddddddd"),
      }),
    );
    const counted = await startIncompatibleHost(runDir, "eeeeeeee", { sessions: 3 });
    // A 1.0.0-shaped handshake: no session count.
    const uncounted = await startIncompatibleHost(runDir, "ffffffff", {});
    const { pool } = createPool(stateDir, runDir);

    const { ended } = await pool.start((sessions) => expect(sessions).toEqual([]));
    expect(existsSync(hostEntryPath(runDir, "dddddddd"))).toBe(false);
    for (const host of [counted, uncounted]) {
      expect(host.received).toEqual(["initialize", "terminate"]);
    }
    expect(ended.toSorted((a, b) => a.hostId.localeCompare(b.hostId))).toEqual([
      { hostId: "eeeeeeee", protocol: "2.0.0", sessions: 3 },
      { hostId: "ffffffff", protocol: "2.0.0", sessions: null },
    ]);
  });

  test("removes binaries no live host runs, and day-old logs of hosts that are gone", async () => {
    const { stateDir, runDir } = tempStateDir();
    await startHost(runDir, "ffffffff", "older-live");
    const old = Date.now() / 1000 - 2 * 24 * 60 * 60;
    for (const build of ["current", "older-live", "unused"]) {
      mkdirSync(join(hostBinDir(stateDir), build), { recursive: true });
    }
    mkdirSync(join(stateDir, "logs"));
    const goneLog = hostLogPath(stateDir, "11111111");
    const liveLog = hostLogPath(stateDir, "ffffffff");
    const recentLog = hostLogPath(stateDir, "22222222");
    for (const log of [goneLog, `${goneLog}.stderr`, liveLog, recentLog]) writeFileSync(log, "");
    for (const log of [goneLog, `${goneLog}.stderr`, liveLog]) utimesSync(log, old, old);
    const { pool } = createPool(stateDir, runDir);

    await startPool(pool);
    expect(existsSync(join(hostBinDir(stateDir), "current"))).toBe(true);
    expect(existsSync(join(hostBinDir(stateDir), "older-live"))).toBe(true);
    expect(existsSync(join(hostBinDir(stateDir), "unused"))).toBe(false);
    expect(
      [goneLog, `${goneLog}.stderr`, liveLog, recentLog].map((log) => existsSync(log)),
    ).toEqual([false, false, true, true]);
  });

  test("keeps the binary of a host whose discovery failed, by the build its entry names", async () => {
    const { stateDir, runDir } = tempStateDir();
    // The host does not answer, and is left be.
    const socket = hostSocketPath(runDir, "34343434");
    await startSilentSocket(socket);
    writeFileSync(
      hostEntryPath(runDir, "34343434"),
      JSON.stringify({ pid: process.pid, build: "unchecked", protocol: "1.0.0", socket }),
    );
    for (const build of ["unchecked", "unused"]) {
      mkdirSync(join(hostBinDir(stateDir), build), { recursive: true });
    }
    const pool = new TerminalHostPool({
      stateDir,
      runDir,
      socketDir: runDir,
      serverBuild: "test",
      hostBuildId: "current",
      perfLog: createNoopLogger(),
      // A failure discovery did not foresee, here in logging what it found.
      log: {
        ...createNoopLogger(),
        warn: () => {
          throw new Error("unforeseen");
        },
      },
    });
    cleanups.push(() => pool.dropAll());

    await startPool(pool);
    expect(existsSync(join(hostBinDir(stateDir), "unchecked"))).toBe(true);
    expect(existsSync(join(hostBinDir(stateDir), "unused"))).toBe(false);
  });

  test("removes no binary while a host that may be running has no known build", async () => {
    const { stateDir, runDir } = tempStateDir();
    // A socket with no entry that does not answer: a host that runs, of a build nothing names.
    await startSilentSocket(hostSocketPath(runDir, "56565656"));
    mkdirSync(join(hostBinDir(stateDir), "unknown"), { recursive: true });
    const { pool } = createPool(stateDir, runDir);

    await startPool(pool);
    expect(existsSync(join(hostBinDir(stateDir), "unknown"))).toBe(true);
  });

  test("a host that is gone reports its sessions ended, and the next spawn starts a new one", async () => {
    const { stateDir, runDir } = tempStateDir();
    const running = await startHost(runDir, "abababab", "current");
    const survivor = await running.host.spawn(spawnRequest("exec sleep 30"));
    const launches: string[] = [];
    const { pool, events } = createPool(stateDir, runDir, async (launch) => {
      launches.push(launch.hostId);
      const started = await startHost(launch.runDir, launch.hostId, launch.hostBuildId);
      return { pid: process.pid, socketPath: started.socketPath };
    });
    await startPool(pool);

    running.stop();
    await until(() => events.some((event) => event.type === "lost"));
    expect(events).toContainEqual({
      type: "lost",
      id: survivor.id,
      epoch: survivor.epoch,
      reason: "host_lost",
    });

    await pool.spawn(spawnRequest("exec sleep 30"));
    expect(launches).toHaveLength(1);
  });

  test("a running host whose socket is gone is reported unreachable, not forgotten", async () => {
    const { stateDir, runDir } = tempStateDir();
    const entry = {
      pid: process.pid,
      build: "purged",
      protocol: "1.0.0",
      socket: hostSocketPath(runDir, "12121212"),
    };
    writeFileSync(hostEntryPath(runDir, "12121212"), JSON.stringify(entry));
    mkdirSync(join(hostBinDir(stateDir), "purged"), { recursive: true });
    const errors: string[] = [];
    const pool = new TerminalHostPool({
      stateDir,
      runDir,
      socketDir: runDir,
      serverBuild: "test",
      hostBuildId: "current",
      log: { ...createNoopLogger(), error: (msg: string) => errors.push(msg) },
      perfLog: createNoopLogger(),
    });
    cleanups.push(() => pool.dropAll());

    expect(await startPool(pool)).toEqual([]);
    expect(errors).toEqual(["Terminal host 12121212 is unreachable: its socket is gone"]);
    // Its entry and binary stay, for the process that still runs from it.
    expect(existsSync(hostEntryPath(runDir, "12121212"))).toBe(true);
    expect(existsSync(join(hostBinDir(stateDir), "purged"))).toBe(true);
  });

  test("events flow even when adopting the sessions found at startup failed", async () => {
    const { stateDir, runDir } = tempStateDir();
    const running = await startHost(runDir, "34343434", "current");
    await running.host.spawn(spawnRequest("exec sleep 30"));
    const { pool, events } = createPool(stateDir, runDir);
    await expect(
      pool.start(() => {
        throw new Error("adopt failed");
      }),
    ).rejects.toThrow("adopt failed");

    const spawned = spawnRequest("exit 0");
    await pool.spawn(spawned);
    await until(() => events.some((event) => event.type === "exit" && event.id === spawned.id));
  });

  test("a late exit of an earlier spawn under the ID leaves its replacement routed", async () => {
    const { stateDir, runDir } = tempStateDir();
    const running = await startHost(runDir, "56565656", "current");
    const { pool, events } = createPool(stateDir, runDir);
    await startPool(pool);
    const replacement = spawnRequest("exec sleep 30");
    await pool.spawn(replacement);

    // An exit of an earlier spawn under the ID, still on its way when the replacement started.
    const stale = { type: "exit", id: replacement.id, epoch: "earlier", exitCode: 0 } as const;
    (running.host as unknown as { emit(event: typeof stale): void }).emit(stale);
    await until(() => events.some((event) => event.type === "exit" && event.epoch === "earlier"));

    pool.destroy(replacement.id);
    await until(() => running.host.sessionIds().length === 0);
  });
});

describe("TerminalHostPool and a host found not answering", () => {
  const session: TerminalSessionInfo = {
    id: crypto.randomUUID(),
    epoch: crypto.randomUUID(),
    offset: 0,
    pid: NO_PROCESS,
    cols: 80,
    rows: 24,
    meta: { worktreePath: "/wt" },
  };

  test("is logged with its pid, and a quit that ends the terminals reaches it by SIGTERM", async () => {
    const { stateDir, runDir } = tempStateDir();
    const quiet = await startQuietHost(runDir, "78787878", [session]);
    const errors: string[] = [];
    const { pool } = createPool(stateDir, runDir, undefined, {
      ...createNoopLogger(),
      error: (msg: string) => errors.push(msg),
    });

    jest.useFakeTimers();
    const connected = quiet.nextConnection();
    const started = pool.start(() => {});
    await connected;
    jest.advanceTimersByTime(INITIALIZE_TIMEOUT_MS);
    await started;
    expect(errors).toEqual([
      `Terminal host 78787878 (pid ${quiet.process.pid}) did not answer the handshake; its terminals are unreachable until it answers`,
    ]);

    await pool.disconnectAll("end");
    await quiet.process.exited;
    expect(quiet.process.signalCode).toBe("SIGTERM");
  });

  test("has its sessions adopted once it answers", async () => {
    const { stateDir, runDir } = tempStateDir();
    const quiet = await startQuietHost(runDir, "79797979", [session]);
    const { pool } = createPool(stateDir, runDir);
    const adopted: TerminalSessionInfo[][] = [];

    jest.useFakeTimers();
    const connected = quiet.nextConnection();
    const started = pool.start((sessions) => {
      adopted.push(sessions);
    });
    await connected;
    // The reconnect starts as soon as the handshake has timed out.
    const retried = quiet.nextConnection();
    jest.advanceTimersByTime(INITIALIZE_TIMEOUT_MS);
    await started;
    await retried;
    quiet.answer();
    // Whichever attempt first reaches it answering, the one under way or one a timer later.
    while (adopted.length < 2) {
      jest.advanceTimersByTime(250);
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
    expect(adopted).toEqual([[], [session]]);
    expect(await pool.list()).toEqual([session]);
  });

  test("does not tell its sessions are known when the pool leaves it unanswered", async () => {
    const { stateDir, runDir } = tempStateDir();
    const quiet = await startQuietHost(runDir, "7b7b7b7b", [session]);
    const { pool } = createPool(stateDir, runDir);
    const known: boolean[] = [];
    pool.onSessionsKnown(() => known.push(pool.sessionsKnown));

    jest.useFakeTimers();
    const connected = quiet.nextConnection();
    const started = pool.start(() => {});
    await connected;
    jest.advanceTimersByTime(INITIALIZE_TIMEOUT_MS);
    await started;
    // Restart Loxel keeps the terminals: this host's sessions outlive the server unadopted.
    pool.dropAll();

    expect(known).toEqual([]);
  });

  test("tells when its sessions are known, once it answers", async () => {
    const { stateDir, runDir } = tempStateDir();
    const quiet = await startQuietHost(runDir, "7a7a7a7a", [session]);
    const { pool } = createPool(stateDir, runDir);
    const known: boolean[] = [];
    pool.onSessionsKnown(() => known.push(pool.sessionsKnown));

    jest.useFakeTimers();
    const connected = quiet.nextConnection();
    const started = pool.start(() => {});
    await connected;
    const retried = quiet.nextConnection();
    jest.advanceTimersByTime(INITIALIZE_TIMEOUT_MS);
    await started;
    expect(pool.sessionsKnown).toBe(false);
    await retried;
    quiet.answer();
    while (known.length === 0) {
      jest.advanceTimersByTime(250);
      await new Promise((resolve) => {
        setImmediate(resolve);
      });
    }
    expect(known).toEqual([true]);
  });
});
