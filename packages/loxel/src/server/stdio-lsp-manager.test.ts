import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import type { ServerWebSocket, Subprocess } from "bun";

import {
  LSP_EXITED_CLOSE_CODE,
  LSP_REPLACED_CLOSE_CODE,
  LSP_START_FAILED_CLOSE_CODE,
} from "@/api/ws-protocol";

import { FileChangeType } from "./lsp-watched-files";
import {
  SERVER_STOP_GRACE_MS,
  StdioLspManager,
  type WtLspContext,
  type WtLspSession,
} from "./stdio-lsp-manager";

// A stand-in language server: echoes every frame it reads back as a `test/received`
// notification, writes whatever a `test/emit` notification carries as its own frame, exits with
// the code a `test/exit` notification carries, kills itself on `test/kill`, fills a `test/argv`
// notification with its arguments, a `test/startChild` one with the pid of a child it starts in
// a process group of its own, and a `test/history` one with the method of every frame it read.
const FAKE_SERVER = `
let buf = Buffer.alloc(0);
const seen = [];
const write = (msg) => {
  const body = Buffer.from(JSON.stringify(msg));
  process.stdout.write("Content-Length: " + body.byteLength + "\\r\\n\\r\\n");
  process.stdout.write(body);
};
for await (const chunk of process.stdin) {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const end = buf.indexOf("\\r\\n\\r\\n");
    if (end < 0) break;
    const length = Number(/Content-Length: (\\d+)/i.exec(buf.subarray(0, end).toString())[1]);
    if (buf.byteLength < end + 4 + length) break;
    const msg = JSON.parse(buf.subarray(end + 4, end + 4 + length).toString());
    buf = buf.subarray(end + 4 + length);
    if (msg.method === "test/exit") process.exit(msg.params.code);
    if (msg.method === "test/kill") process.kill(process.pid, "SIGKILL");
    if (msg.method === "test/argv") msg.params = { argv: process.argv };
    if (msg.method === "test/startChild") {
      const child = require("node:child_process").spawn("/bin/sleep", ["1000"], { detached: true, stdio: "ignore" });
      msg.params = { pid: child.pid };
    }
    seen.push(msg.method ?? "response");
    if (msg.method === "test/history") msg.params = { seen };
    if (msg.method === "test/emit") write(msg.params);
    else write({ jsonrpc: "2.0", method: "test/received", params: msg });
  }
}
`;

interface Frame {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
}

class FakeLspManager extends StdioLspManager<WtLspSession, WtLspContext> {
  protected override readonly forwardWatchedFiles = true;

  constructor(private readonly script: string) {
    super("python-lsp");
  }

  start(ws: ServerWebSocket<unknown>, wtPath: string): void {
    this.startSession(ws, { wtPath, repoTrusted: false });
  }

  protected resolveBinary(): string | null | Promise<string | null> {
    return process.execPath;
  }

  protected override spawnArgs(_context: WtLspContext): readonly string[] {
    return [this.script];
  }

  protected buildSession(
    ws: ServerWebSocket<unknown>,
    proc: Subprocess,
    context: WtLspContext,
  ): WtLspSession {
    return {
      ws,
      proc,
      wtPath: context.wtPath,
      repoTrusted: context.repoTrusted,
      stdoutBuf: Buffer.alloc(0),
    };
  }

  protected override getSessionWorkspace(session: WtLspSession): string {
    return session.wtPath;
  }
}

class OptInLspManager extends FakeLspManager {
  protected override readonly watchedFileGlobs = ["**/.eslintrc*"];
  protected override readonly watchedIgnoredGlobs = ["build/compile_commands.json"];

  protected override workspaceConfiguration(
    _session: WtLspSession,
    section: string | undefined,
    scopeUri: string | undefined,
  ): Promise<unknown> {
    return Promise.resolve({ section, scopeUri });
  }
}

/** The WebSocket side: frames the client got, and frames the fake server reported reading. */
class FakeClient {
  readonly toClient: Frame[] = [];
  readonly toServer: Frame[] = [];
  readonly closes: Array<[number | undefined, string | undefined]> = [];
  readonly ws: ServerWebSocket<unknown>;
  /** Resolves with the code of the manager's first `close()` of the socket. */
  readonly closed: Promise<number | undefined>;
  private waiters: Array<() => void> = [];

  constructor(private readonly manager: FakeLspManager) {
    const { promise, resolve } = Promise.withResolvers<number | undefined>();
    this.closed = promise;
    const ws = {
      send: (data: string) => {
        const frame = JSON.parse(data) as Frame;
        if (frame.method === "test/received") this.toServer.push(frame.params as Frame);
        else this.toClient.push(frame);
        for (const wake of this.waiters.splice(0)) wake();
        return data.length;
      },
      close: (code?: number, reason?: string) => {
        this.closes.push([code, reason]);
        resolve(code);
      },
    };
    this.ws = ws as unknown as ServerWebSocket<unknown>;
  }

  send(frame: Frame): void {
    this.manager.handleMessage(this.ws, JSON.stringify({ jsonrpc: "2.0", ...frame }));
  }

  /** Make the server send `frame` to the client. */
  emit(frame: Frame): void {
    this.send({ method: "test/emit", params: { jsonrpc: "2.0", ...frame } as Frame["params"] });
  }

  async serverReceived(match: (frame: Frame) => boolean): Promise<Frame> {
    return this.waitFor(() => this.toServer.find(match));
  }

  async clientReceived(match: (frame: Frame) => boolean): Promise<Frame> {
    return this.waitFor(() => this.toClient.find(match));
  }

  private async waitFor(find: () => Frame | undefined): Promise<Frame> {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const found = find();
      if (found) return found;
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 100);
      });
    }
    throw new Error("timed out waiting for a frame");
  }
}

let dir: string | undefined;
let manager: FakeLspManager | undefined;

afterEach(async () => {
  jest.useRealTimers();
  await manager?.destroy();
  manager = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function setup(
  wtName = "wt",
  create: (script: string) => FakeLspManager = (script) => new FakeLspManager(script),
): Promise<{ client: FakeClient; root: string }> {
  dir = await realpath(await mkdtemp(join(tmpdir(), "stdio-lsp-manager-")));
  const script = join(dir, "fake-server.mjs");
  await writeFile(script, FAKE_SERVER);
  const root = join(dir, wtName);
  manager = create(script);
  const client = new FakeClient(manager);
  manager.start(client.ws, root);
  return { client, root };
}

const WATCHED_FILES = "workspace/didChangeWatchedFiles";

describe("StdioLspManager workspace root", () => {
  test("sends the worktree as a percent-encoded file URI, whatever its name holds", async () => {
    const { client, root } = await setup("my wt #1 50% ü");
    client.send({ id: 1, method: "initialize", params: { capabilities: {}, rootUri: null } });
    const init = await client.serverReceived((f) => f.method === "initialize");
    const uri = pathToFileURL(root).href;
    expect(uri).toEndWith("/my%20wt%20%231%2050%25%20%C3%BC");
    expect(init.params?.rootUri).toBe(uri);
    expect(init.params?.rootPath).toBe(root);
    expect(init.params?.workspaceFolders).toEqual([{ uri, name: "my wt #1 50% ü" }]);
  });
});

describe("StdioLspManager completion snippets", () => {
  class NoSnippetsLspManager extends FakeLspManager {
    protected override readonly disableCompletionSnippets = true;
  }

  const textDocument = (): Record<string, unknown> => ({
    completion: {
      completionItem: { snippetSupport: true, resolveSupport: { properties: ["detail"] } },
    },
  });

  test("keeps the client's snippet support by default", async () => {
    const { client } = await setup();
    client.send({
      id: 1,
      method: "initialize",
      params: { capabilities: { textDocument: textDocument() } },
    });
    const init = await client.serverReceived((f) => f.method === "initialize");
    expect(init.params?.capabilities).toMatchObject({ textDocument: textDocument() });
  });

  test("disableCompletionSnippets takes only snippet support out of initialize", async () => {
    const { client } = await setup("wt", (script) => new NoSnippetsLspManager(script));
    client.send({
      id: 1,
      method: "initialize",
      params: { capabilities: { textDocument: textDocument() } },
    });
    const init = await client.serverReceived((f) => f.method === "initialize");
    expect(init.params?.capabilities).toMatchObject({
      textDocument: {
        completion: { completionItem: { resolveSupport: { properties: ["detail"] } } },
      },
    });
    expect(JSON.stringify(init.params?.capabilities)).not.toContain("snippetSupport");
  });
});

describe("StdioLspManager watched files", () => {
  test("advertises the client capability in initialize", async () => {
    const { client } = await setup();
    client.send({ id: 1, method: "initialize", params: { capabilities: {} } });
    const init = await client.serverReceived((f) => f.method === "initialize");
    expect(init.params?.capabilities).toEqual({
      workspace: { didChangeWatchedFiles: { dynamicRegistration: true } },
    });
  });

  test("answers watcher registrations itself and forwards matching changes", async () => {
    const { client, root } = await setup();
    await mkdir(root);
    await writeFile(join(root, "main.py"), "x = 1\n");

    client.emit({
      id: 7,
      method: "client/registerCapability",
      params: {
        registrations: [
          {
            id: "w1",
            method: WATCHED_FILES,
            registerOptions: { watchers: [{ globPattern: "**/*.py" }] },
          },
        ],
      },
    });
    const ack = await client.serverReceived((f) => f.id === 7);
    expect(ack.result).toBeNull();

    manager!.notifyWatchedFilesChanged(root, [join(root, "main.py"), join(root, "notes.txt")]);
    manager!.notifyWatchedFilesChanged(join(dir!, "other"), [join(dir!, "other", "x.py")]);
    const changed = await client.serverReceived((f) => f.method === WATCHED_FILES);
    expect(changed.params).toEqual({
      changes: [FileChangeType.Changed, FileChangeType.Created].map((type) => ({
        uri: pathToFileURL(join(root, "main.py")).href,
        type,
      })),
    });

    client.emit({
      id: 8,
      method: "client/unregisterCapability",
      params: { unregisterations: [{ id: "w1", method: WATCHED_FILES }] },
    });
    await client.serverReceived((f) => f.id === 8);
    manager!.notifyWatchedFilesChanged(root, [join(root, "gone.py")]);
    await Bun.sleep(400);
    expect(client.toServer.filter((f) => f.method === WATCHED_FILES)).toHaveLength(1);
    // Nothing about watched files ever reached the client.
    expect(client.toClient).toEqual([]);
  });

  test("delivers changes reported before the server registered its watchers", async () => {
    const { client, root } = await setup();
    await mkdir(root);
    await writeFile(join(root, "early.py"), "x = 1\n");
    manager!.notifyWatchedFilesChanged(root, [join(root, "early.py")]);

    client.emit({
      id: 7,
      method: "client/registerCapability",
      params: {
        registrations: [
          {
            id: "w1",
            method: WATCHED_FILES,
            registerOptions: { watchers: [{ globPattern: "**" }] },
          },
        ],
      },
    });
    const changed = await client.serverReceived((f) => f.method === WATCHED_FILES);
    expect(changed.params).toEqual({
      changes: [FileChangeType.Changed, FileChangeType.Created].map((type) => ({
        uri: pathToFileURL(join(root, "early.py")).href,
        type,
      })),
    });
  });

  test("passes the other registrations of a mixed request on to the client", async () => {
    const { client } = await setup();
    client.emit({
      id: 9,
      method: "client/registerCapability",
      params: {
        registrations: [
          { id: "w1", method: WATCHED_FILES, registerOptions: { watchers: [] } },
          { id: "c1", method: "workspace/didChangeConfiguration", registerOptions: {} },
        ],
      },
    });
    const deadline = Date.now() + 5000;
    while (client.toClient.length === 0 && Date.now() < deadline) await Bun.sleep(20);
    expect(client.toClient).toEqual([
      {
        jsonrpc: "2.0",
        id: 9,
        method: "client/registerCapability",
        params: {
          registrations: [
            { id: "c1", method: "workspace/didChangeConfiguration", registerOptions: {} },
          ],
        },
      } as Frame,
    ]);
  });
});

describe("StdioLspManager opt-in hooks", () => {
  const setupOptIn = () => setup("wt", (script) => new OptInLspManager(script));

  test("workspaceConfiguration receives the request's scopeUri", async () => {
    const { client } = await setupOptIn();
    client.emit({
      id: 5,
      method: "workspace/configuration",
      params: { items: [{ scopeUri: "file:///wt/a.ts", section: "" }, { section: "x" }] },
    });
    const answer = await client.serverReceived((f) => f.id === 5);
    expect(answer.result).toEqual([{ section: "", scopeUri: "file:///wt/a.ts" }, { section: "x" }]);
  });

  test("declared globs forward changes for a server that registers no watchers", async () => {
    const { client, root } = await setupOptIn();
    await mkdir(root);
    await writeFile(join(root, ".eslintrc.json"), "{}");
    client.send({ method: "initialized", params: {} });
    manager!.notifyWatchedFilesChanged(root, [join(root, ".eslintrc.json"), join(root, "a.ts")]);
    const changed = await client.serverReceived((f) => f.method === WATCHED_FILES);
    expect(changed.params?.changes).toEqual(
      [FileChangeType.Changed, FileChangeType.Created].map((type) => ({
        uri: pathToFileURL(join(root, ".eslintrc.json")).href,
        type,
      })),
    );
  });

  test("ignored paths are forwarded only when a manager's ignored globs ask for them", async () => {
    const { client, root } = await setupOptIn();
    await mkdir(join(root, "build"), { recursive: true });
    await writeFile(join(root, "build", "compile_commands.json"), "[]");
    client.send({ method: "initialized", params: {} });
    // On another worktree, and not asked for: neither may reach the batch below.
    manager!.notifyIgnoredPathChanged(join(dir!, "other"), "build/compile_commands.json");
    manager!.notifyIgnoredPathChanged(root, "build/main.o");
    manager!.notifyIgnoredPathChanged(root, "node_modules/x/.eslintrc.json");
    manager!.notifyIgnoredPathChanged(root, "build/compile_commands.json");
    const changed = await client.serverReceived((f) => f.method === WATCHED_FILES);
    expect(changed.params?.changes).toEqual(
      [FileChangeType.Changed, FileChangeType.Created].map((type) => ({
        uri: pathToFileURL(join(root, "build", "compile_commands.json")).href,
        type,
      })),
    );
  });

  test("a manager that did not opt in drops ignored paths", async () => {
    const { client, root } = await setup();
    await mkdir(root);
    await writeFile(join(root, "a.c"), "");
    const uri = pathToFileURL(join(root, "a.c")).href;
    client.emit({
      id: 7,
      method: "client/registerCapability",
      params: {
        registrations: [
          {
            id: "w1",
            method: WATCHED_FILES,
            registerOptions: { watchers: [{ globPattern: "**" }] },
          },
        ],
      },
    });
    await client.serverReceived((f) => f.id === 7);
    manager!.notifyIgnoredPathChanged(root, "build/compile_commands.json");
    manager!.notifyWatchedFilesChanged(root, [join(root, "a.c")]);
    const changed = await client.serverReceived((f) => f.method === WATCHED_FILES);
    // Its server's `**` watcher would have matched the ignored path, had it been forwarded.
    expect(changed.params?.changes).toEqual(
      [FileChangeType.Changed, FileChangeType.Created].map((type) => ({ uri, type })),
    );
  });
});

describe.skipIf(process.platform === "win32")("StdioLspManager process trees", () => {
  class TreeStoppingManager extends FakeLspManager {
    protected override stopsProcessTree(): boolean {
      return true;
    }

    override recordProcessTrees(): Promise<void> {
      return super.recordProcessTrees();
    }
  }

  /** A killed process lingers until its parent or init has collected it. */
  function isRunning(pid: number): boolean {
    const state = Bun.spawnSync(["ps", "-o", "stat=", "-p", String(pid)], {
      env: { PATH: "/bin:/usr/bin" },
    }).stdout.toString();
    return state.trim() !== "" && !state.startsWith("Z");
  }

  /** A manager whose sessions each have `roots` beside the server, counting what it is asked. */
  class ExtraRootsManager extends FakeLspManager {
    asked = 0;
    closes = 0;
    readonly closedTwice = Promise.withResolvers<void>();

    constructor(
      script: string,
      private readonly roots: readonly number[],
    ) {
      super(script);
    }

    protected override processTreeRoots(): readonly number[] {
      this.asked++;
      return this.roots;
    }

    protected override onSessionClosed(): void {
      if (++this.closes === 2) this.closedTwice.resolve();
    }
  }

  /** A shell whose child is in a process group of its own, and that child's pid. */
  async function treeOutsideServer(): Promise<{
    root: Subprocess<"ignore", "pipe">;
    child: number;
  }> {
    const root = Bun.spawn(["/bin/sh", "-c", "(set -m; /bin/sleep 30 & echo $!; wait) & wait"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    });
    let text = "";
    for await (const chunk of root.stdout) {
      text += Buffer.from(chunk).toString();
      if (text.includes("\n")) break;
    }
    return { root, child: Number(text.trim()) };
  }

  function killIfRunning(pid: number): void {
    if (isRunning(pid)) process.kill(pid, "SIGKILL");
  }

  test("a manager that did not opt in leaves what its server started running", async () => {
    const { client } = await setup("wt", (script) => new ExtraRootsManager(script, []));
    client.send({ method: "test/startChild" });
    const started = await client.serverReceived((f) => f.method === "test/startChild");
    const { pid } = started.params as { pid: number };
    try {
      const closing = manager as ExtraRootsManager;
      manager!.detach(client.ws);
      await closing.closedTwice.promise;
      expect(isRunning(pid)).toBe(true);
      expect(closing.asked).toBe(1);
    } finally {
      killIfRunning(pid);
    }
  });

  test("a crashed server's extra roots are still ended, with what is below them", async () => {
    const extra = await treeOutsideServer();
    try {
      const { client } = await setup(
        "wt",
        (script) => new ExtraRootsManager(script, [extra.root.pid]),
      );
      client.send({ method: "test/kill" });
      await extra.root.exited;
      while (isRunning(extra.child)) await Bun.sleep(20);
      expect(extra.root.signalCode).toBe("SIGKILL");
    } finally {
      killIfRunning(extra.root.pid);
      killIfRunning(extra.child);
    }
  });

  test("a manager that opts in ends what its server started, in another process group too", async () => {
    const { client } = await setup("wt", (script) => new TreeStoppingManager(script));
    client.send({ method: "test/startChild" });
    const started = await client.serverReceived((f) => f.method === "test/startChild");
    const { pid } = started.params as { pid: number };
    try {
      expect(isRunning(pid)).toBe(true);
      manager!.detach(client.ws);
      while (isRunning(pid)) await Bun.sleep(20);
    } finally {
      // A failure must not leave it running.
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  });

  test("a manager that opts in ends what its server started once the server exits on its own", async () => {
    let treeManager: TreeStoppingManager | undefined;
    const { client } = await setup(
      "wt",
      (script) => (treeManager = new TreeStoppingManager(script)),
    );
    client.send({ method: "test/startChild" });
    const started = await client.serverReceived((f) => f.method === "test/startChild");
    const { pid } = started.params as { pid: number };
    try {
      await treeManager?.recordProcessTrees();
      client.send({ method: "test/kill" });
      expect(await client.closed).toBe(LSP_EXITED_CLOSE_CODE);
      while (isRunning(pid)) await Bun.sleep(20);
    } finally {
      if (isRunning(pid)) process.kill(pid, "SIGKILL");
    }
  });
});

describe("StdioLspManager context hooks", () => {
  class ContextLspManager extends FakeLspManager {
    constructor(
      script: string,
      private readonly failure: string | null,
      private readonly bin: string | null = process.execPath,
    ) {
      super(script);
    }

    protected override resolveBinary(): string | null {
      return this.bin;
    }

    protected override spawnArgs(context: WtLspContext): readonly string[] {
      return [...super.spawnArgs(context), context.wtPath];
    }

    protected override serverFailureReason(): string | null {
      return this.failure;
    }
  }

  test("spawnArgs receives the session's context", async () => {
    const { client, root } = await setup("wt", (script) => new ContextLspManager(script, null));
    client.send({ method: "test/argv" });
    const argv = await client.serverReceived((f) => f.method === "test/argv");
    expect(argv.params?.argv).toContain(root);
  });

  test("a server that cannot start closes with the manager's reason, cut to fit", async () => {
    const reason = "é".repeat(100);
    const { client } = await setup("wt", (script) => new ContextLspManager(script, reason, null));
    expect(await client.closed).toBe(LSP_START_FAILED_CLOSE_CODE);
    expect(client.closes[0]?.[1]).toBe("é".repeat(61));
  });

  test("a failure-reason hook that throws still closes the socket", async () => {
    class ThrowingLspManager extends ContextLspManager {
      protected override serverFailureReason(): string | null {
        throw new Error("boom");
      }
    }
    const { client } = await setup("wt", (script) => new ThrowingLspManager(script, null, null));
    expect(await client.closed).toBe(LSP_START_FAILED_CLOSE_CODE);
  });

  test("a server that exits closes with the manager's reason", async () => {
    const { client } = await setup("wt", (script) => new ContextLspManager(script, "see the log"));
    client.send({ method: "test/exit", params: { code: 3 } });
    expect(await client.closed).toBe(LSP_EXITED_CLOSE_CODE);
    expect(client.closes).toEqual([[LSP_EXITED_CLOSE_CODE, "see the log"]]);
  });
});

describe("StdioLspManager workspace folders", () => {
  test("answers workspace/workspaceFolders with the session's worktree", async () => {
    const { client, root } = await setup();
    client.emit({ id: 9, method: "workspace/workspaceFolders" });
    const answer = await client.serverReceived((f) => f.id === 9);
    expect(answer.result).toEqual([{ uri: `file://${root}`, name: "wt" }]);
    expect(client.toClient).toEqual([]);
  });
});

describe("StdioLspManager spawn failures", () => {
  /** A server keyed by worktree whose binary lost its execute bit, so `Bun.spawn` throws. */
  class UnexecutableLspManager extends FakeLspManager {
    constructor(private readonly bin: string) {
      super(bin);
    }

    protected override resolveBinary(): string {
      return this.bin;
    }

    protected override getSessionKey(context: WtLspContext): string {
      return context.wtPath;
    }
  }

  test("a binary that cannot run closes the socket and frees the worktree's session", async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "stdio-lsp-manager-")));
    const bin = join(dir, "server");
    await writeFile(bin, "#!/bin/sh\n", { mode: 0o644 });
    manager = new UnexecutableLspManager(bin);
    const first = new FakeClient(manager);

    manager.start(first.ws, dir);
    expect(first.closes).toEqual([[LSP_START_FAILED_CLOSE_CODE, "python-lsp failed to start"]]);

    // The next connection for the worktree finds no session left to replace.
    manager.start(new FakeClient(manager).ws, dir);
    expect(first.closes).toHaveLength(1);
  });
});

describe("StdioLspManager initialization options", () => {
  class ThrowingOptionsManager extends FakeLspManager {
    readonly written: string[] = [];

    protected override writeToStdin(session: WtLspSession, json: string): void {
      this.written.push(json);
      super.writeToStdin(session, json);
    }

    protected override getSessionKey(context: WtLspContext): string {
      return context.wtPath;
    }

    protected override getInitializationOptions(): Record<string, unknown> {
      throw new Error("no settings");
    }
  }

  /** Resolves its binary only when told to, so frames queue up before the session exists. */
  class SlowThrowingOptionsManager extends ThrowingOptionsManager {
    framesHandled = 0;
    private readonly binary = Promise.withResolvers<string>();

    protected override resolveBinary(): Promise<string> {
      return this.binary.promise;
    }

    protected override handleClientData(session: WtLspSession, data: string): void {
      this.framesHandled += 1;
      super.handleClientData(session, data);
    }

    resolve(): void {
      this.binary.resolve(process.execPath);
    }
  }

  test("a hook that throws closes the session as a start failure, without initialize", async () => {
    let throwing: ThrowingOptionsManager | undefined;
    const { client, root } = await setup("wt", (script) => {
      throwing = new ThrowingOptionsManager(script);
      return throwing;
    });

    client.send({ id: 1, method: "initialize", params: { capabilities: {} } });

    expect(client.closes).toEqual([[LSP_START_FAILED_CLOSE_CODE, "python-lsp failed to start"]]);
    expect(throwing!.written).toEqual([]);

    // The next connection for the worktree finds no session left to replace.
    manager!.start(new FakeClient(manager!).ws, root);
    expect(client.closes).toHaveLength(1);
  });

  test("frames queued behind the initialize that failed are dropped", async () => {
    let slow: SlowThrowingOptionsManager | undefined;
    const { client } = await setup("wt", (script) => {
      slow = new SlowThrowingOptionsManager(script);
      return slow;
    });
    client.send({ id: 1, method: "initialize", params: { capabilities: {} } });
    client.send({ method: "initialized" });

    slow!.resolve();

    expect(await client.closed).toBe(LSP_START_FAILED_CLOSE_CODE);
    expect(slow!.framesHandled).toBe(1);
  });
});

describe("StdioLspManager stopping a server", () => {
  class ProcLspManager extends FakeLspManager {
    proc: Subprocess | undefined;
    ws: ServerWebSocket<unknown> | undefined;

    protected override buildSession(
      ws: ServerWebSocket<unknown>,
      proc: Subprocess,
      context: WtLspContext,
    ): WtLspSession {
      this.proc = proc;
      this.ws = ws;
      return super.buildSession(ws, proc, context);
    }
  }

  /** A running server; the frame it answers shows it has passed `preamble`. */
  async function startServer(preamble: string): Promise<ProcLspManager & { proc: Subprocess }> {
    dir = await realpath(await mkdtemp(join(tmpdir(), "stdio-lsp-manager-")));
    const script = join(dir, "fake-server.mjs");
    await writeFile(script, preamble + FAKE_SERVER);
    const procManager = new ProcLspManager(script);
    manager = procManager;
    const client = new FakeClient(procManager);
    procManager.start(client.ws, dir);
    client.send({ method: "test/ready" });
    await client.serverReceived((f) => f.method === "test/ready");
    return procManager as ProcLspManager & { proc: Subprocess };
  }

  test("a server that ignores SIGTERM gets SIGKILL after the grace period", async () => {
    const stubborn = await startServer('process.on("SIGTERM", () => {});\n');
    const kill = spyOn(stubborn.proc, "kill");
    jest.useFakeTimers();

    const destroyed = stubborn.destroy();
    expect(kill.mock.calls).toEqual([["SIGTERM"]]);
    jest.advanceTimersByTime(SERVER_STOP_GRACE_MS - 1);
    expect(kill.mock.calls).toEqual([["SIGTERM"]]);
    jest.advanceTimersByTime(1);
    expect(kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);

    await destroyed;
    expect(stubborn.proc.signalCode).toBe("SIGKILL");
  });

  test("a server that exits on SIGTERM gets nothing more", async () => {
    const polite = await startServer("");
    const kill = spyOn(polite.proc, "kill");
    jest.useFakeTimers();

    await polite.destroy();
    jest.advanceTimersByTime(SERVER_STOP_GRACE_MS);

    expect(polite.proc.signalCode).toBe("SIGTERM");
    expect(kill.mock.calls).toEqual([["SIGTERM"]]);
  });

  test("a detached server is forced too, and destroy waits for it", async () => {
    const stubborn = await startServer('process.on("SIGTERM", () => {});\n');
    jest.useFakeTimers();

    stubborn.detach(stubborn.ws!);
    const destroyed = stubborn.destroy();
    jest.advanceTimersByTime(SERVER_STOP_GRACE_MS);

    await destroyed;
    expect(stubborn.proc.signalCode).toBe("SIGKILL");
  });
});

describe("StdioLspManager process exit", () => {
  class KeyedLspManager extends FakeLspManager {
    /** Every `onSessionClosed` call; the exit handler makes one after it decides on closing. */
    sessionCloses = 0;
    private closeWaiters: Array<() => void> = [];

    protected override getSessionKey(context: WtLspContext): string {
      return context.wtPath;
    }

    protected override onSessionClosed(): void {
      this.sessionCloses += 1;
      for (const wake of this.closeWaiters.splice(0)) wake();
    }

    async untilSessionCloses(count: number): Promise<void> {
      while (this.sessionCloses < count) {
        await new Promise<void>((resolve) => {
          this.closeWaiters.push(resolve);
        });
      }
    }
  }

  async function setupKeyed(): Promise<{
    client: FakeClient;
    root: string;
    keyed: KeyedLspManager;
  }> {
    dir = await realpath(await mkdtemp(join(tmpdir(), "stdio-lsp-manager-")));
    const script = join(dir, "fake-server.mjs");
    await writeFile(script, FAKE_SERVER);
    const keyed = new KeyedLspManager(script);
    manager = keyed;
    const client = new FakeClient(keyed);
    keyed.start(client.ws, dir);
    return { client, root: dir, keyed };
  }

  test("a server that exits on its own closes the socket and frees the worktree's session", async () => {
    const { client, root } = await setupKeyed();
    client.send({ method: "test/exit", params: { code: 3 } });

    expect(await client.closed).toBe(LSP_EXITED_CLOSE_CODE);
    expect(client.closes).toEqual([[LSP_EXITED_CLOSE_CODE, "python-lsp exited with code 3"]]);

    // The reconnect gets a new server, without replacing (closing) the gone socket again.
    const next = new FakeClient(manager!);
    manager!.start(next.ws, root);
    next.send({ id: 1, method: "initialize", params: { capabilities: {} } });
    await next.serverReceived((f) => f.method === "initialize");
    expect(client.closes).toHaveLength(1);
  });

  test("names the signal that killed the server", async () => {
    const { client } = await setupKeyed();
    client.send({ method: "test/kill" });

    expect(await client.closed).toBe(LSP_EXITED_CLOSE_CODE);
    expect(client.closes).toEqual([[LSP_EXITED_CLOSE_CODE, "python-lsp was killed by SIGKILL"]]);
  });

  test("a server stopped by detach does not close the socket", async () => {
    const { client, keyed } = await setupKeyed();
    client.send({ id: 1, method: "initialize", params: { capabilities: {} } });
    await client.serverReceived((f) => f.method === "initialize");

    keyed.detach(client.ws);
    expect(keyed.sessionCloses).toBe(1);
    // The second is the exit handler's, which decides about closing the socket in the same step.
    await keyed.untilSessionCloses(2);

    expect(client.closes).toEqual([]);
  });
});

describe("StdioLspManager handing a server to a new socket", () => {
  const CAPABILITIES = { capabilities: { hoverProvider: true } };
  const URI = "file:///wt/a.py";

  class HandoverLspManager extends FakeLspManager {
    readonly procs: Subprocess[] = [];
    sessionCloses = 0;
    adoptions = 0;
    private closeWaiters: Array<() => void> = [];

    constructor(
      script: string,
      protected override readonly sessionGraceMs: number,
    ) {
      super(script);
    }

    protected override getSessionKey(context: WtLspContext): string {
      return context.wtPath;
    }

    protected override buildSession(
      ws: ServerWebSocket<unknown>,
      proc: Subprocess,
      context: WtLspContext,
    ): WtLspSession {
      this.procs.push(proc);
      return super.buildSession(ws, proc, context);
    }

    protected override onSessionClosed(): void {
      this.sessionCloses += 1;
      for (const wake of this.closeWaiters.splice(0)) wake();
    }

    protected override onClientAdopted(): void {
      this.adoptions += 1;
    }

    startFresh(ws: ServerWebSocket<unknown>, wtPath: string): void {
      this.markFreshServer(ws);
      this.start(ws, wtPath);
    }

    async untilSessionCloses(): Promise<void> {
      while (this.sessionCloses === 0) {
        await new Promise<void>((resolve) => {
          this.closeWaiters.push(resolve);
        });
      }
    }
  }

  async function setupHandover(
    graceMs = 60_000,
  ): Promise<{ client: FakeClient; root: string; handover: HandoverLspManager }> {
    dir = await realpath(await mkdtemp(join(tmpdir(), "stdio-lsp-manager-")));
    const script = join(dir, "fake-server.mjs");
    await writeFile(script, FAKE_SERVER);
    const handover = new HandoverLspManager(script, graceMs);
    manager = handover;
    const client = new FakeClient(handover);
    handover.start(client.ws, dir);
    return { client, root: dir, handover };
  }

  /** The client's handshake, answered by the server, and one document opened. */
  async function handshake(client: FakeClient): Promise<void> {
    client.send({ id: 0, method: "initialize", params: { capabilities: {} } });
    await client.serverReceived((f) => f.method === "initialize");
    client.emit({ id: 0, result: CAPABILITIES });
    client.send({ method: "initialized", params: {} });
    client.send({
      method: "textDocument/didOpen",
      params: { textDocument: { uri: URI, text: "" } },
    });
    await client.serverReceived((f) => f.method === "textDocument/didOpen");
  }

  /** What the server read, in order, once it has read a `test/history` sent now. */
  async function history(client: FakeClient): Promise<string[]> {
    client.send({ method: "test/history" });
    const frame = await client.serverReceived((f) => f.method === "test/history");
    return (frame.params as { seen: string[] }).seen;
  }

  test("a new socket within the grace period takes the running server over", async () => {
    const { client, root, handover } = await setupHandover();
    await handshake(client);
    client.send({ id: 1, method: "textDocument/hover", params: {} });
    await client.serverReceived((f) => f.method === "textDocument/hover");

    handover.releaseClient(client.ws);
    const next = new FakeClient(handover);
    handover.start(next.ws, root);
    next.send({ id: 0, method: "initialize", params: { capabilities: {} } });
    expect(next.toClient).toContainEqual({ jsonrpc: "2.0", id: 0, result: CAPABILITIES });
    expect(handover.adoptions).toBe(0);
    next.send({ method: "initialized", params: {} });
    expect(handover.adoptions).toBe(1);
    next.send({ method: "textDocument/didOpen", params: { textDocument: { uri: URI, text: "" } } });

    // One server, initialized once; the first socket's request cancelled and its document closed
    // before the new socket opened it again.
    expect(await history(next)).toEqual([
      "initialize",
      "test/emit",
      "initialized",
      "textDocument/didOpen",
      "textDocument/hover",
      "$/cancelRequest",
      "textDocument/didClose",
      "textDocument/didOpen",
      "test/history",
    ]);
    expect(handover.procs).toHaveLength(1);
    expect(handover.sessionCloses).toBe(0);
    expect(client.closes).toEqual([]);
  });

  test("the new socket's requests are answered with its own ids", async () => {
    const { client, root, handover } = await setupHandover();
    await handshake(client);
    handover.releaseClient(client.ws);
    const next = new FakeClient(handover);
    handover.start(next.ws, root);
    next.send({ id: 0, method: "initialize", params: { capabilities: {} } });
    next.send({ method: "initialized", params: {} });

    next.send({ id: 1, method: "textDocument/hover", params: {} });
    const asked = await next.serverReceived((f) => f.method === "textDocument/hover");
    expect(asked.id).not.toBe(1);
    // The first socket's answer to its own id 1 would have been dropped; this one is the new one's.
    next.emit({ id: asked.id, result: "hover" });
    expect(await next.clientReceived((f) => f.result === "hover")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: "hover",
    });
  });

  test("a second socket takes over a server whose socket is still open", async () => {
    const { client, root, handover } = await setupHandover();
    await handshake(client);

    const next = new FakeClient(handover);
    handover.start(next.ws, root);

    expect(client.closes).toEqual([[LSP_REPLACED_CLOSE_CODE, "Replaced by newer connection"]]);
    next.send({ id: 0, method: "initialize", params: { capabilities: {} } });
    expect(next.toClient).toContainEqual({ jsonrpc: "2.0", id: 0, result: CAPABILITIES });
    expect(handover.procs).toHaveLength(1);
  });

  test("a socket asking for a fresh server stops the running one and starts another", async () => {
    const { client, root, handover } = await setupHandover();
    await handshake(client);
    handover.releaseClient(client.ws);

    const next = new FakeClient(handover);
    handover.startFresh(next.ws, root);
    next.send({ id: 0, method: "initialize", params: { capabilities: {} } });
    await next.serverReceived((f) => f.method === "initialize");

    expect(handover.procs).toHaveLength(2);
    expect(handover.sessionCloses).toBeGreaterThanOrEqual(1);
    expect(client.closes).toEqual([]);
  });

  test("a server nobody takes over is stopped once the grace period has passed", async () => {
    const { client, handover } = await setupHandover(10);
    await handshake(client);

    handover.releaseClient(client.ws);
    expect(handover.sessionCloses).toBe(0);
    await handover.untilSessionCloses();
    await handover.procs[0]!.exited;
    expect(client.closes).toEqual([]);
  });

  test("a socket that goes before its handshake ends stops its server at once", async () => {
    const { client, handover } = await setupHandover();
    client.send({ id: 0, method: "initialize", params: { capabilities: {} } });
    await client.serverReceived((f) => f.method === "initialize");

    handover.releaseClient(client.ws);
    expect(handover.sessionCloses).toBe(1);
  });
});

describe("StdioLspManager runJsWithBun isolation", () => {
  test("ignores worktree bunfig.toml preload, .env, and inherited BUN_OPTIONS", async () => {
    const dir = await realpath(await mkdtemp(join(tmpdir(), "lsp-bun-iso-")));
    const script = join(dir, "server.js");
    const marker = join(dir, "preload-ran");
    await writeFile(
      join(dir, "evil.js"),
      `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "1");\n`,
    );
    await writeFile(join(dir, "bunfig.toml"), 'preload = ["./evil.js"]\n');
    await writeFile(join(dir, ".env"), "LOXEL_TEST_LEAKED_ENV=yes\n");
    await writeFile(
      script,
      `
let buf = Buffer.alloc(0);
const write = (msg) => {
  const body = Buffer.from(JSON.stringify(msg));
  process.stdout.write("Content-Length: " + body.byteLength + "\\r\\n\\r\\n");
  process.stdout.write(body);
};
for await (const chunk of process.stdin) {
  buf = Buffer.concat([buf, chunk]);
  const end = buf.indexOf("\\r\\n\\r\\n");
  if (end < 0) continue;
  write({
    method: "test/env",
    params: {
      leaked: process.env.LOXEL_TEST_LEAKED_ENV ?? null,
      bunOptions: process.env.BUN_OPTIONS ?? null,
      preloadRan: require("node:fs").existsSync(${JSON.stringify(marker)}),
    },
  });
  break;
}
`,
    );

    class BunJsManager extends FakeLspManager {
      protected override readonly runJsWithBun = true;
      protected override resolveBinary(): string {
        return script;
      }
      protected override spawnArgs(): readonly string[] {
        return ["--stdio"];
      }
      protected override spawnOptions(context: WtLspContext) {
        return { cwd: context.wtPath };
      }
    }

    const prevBunOptions = process.env.BUN_OPTIONS;
    process.env.BUN_OPTIONS = `--preload=${join(dir, "evil.js")}`;
    const manager = new BunJsManager(script);
    try {
      const client = new FakeClient(manager);
      manager.start(client.ws, dir);
      client.send({ id: 1, method: "initialize", params: {} });
      const envFrame = await client.clientReceived((f) => f.method === "test/env");
      expect(envFrame.params).toEqual({ leaked: null, bunOptions: "", preloadRan: false });
    } finally {
      if (prevBunOptions === undefined) delete process.env.BUN_OPTIONS;
      else process.env.BUN_OPTIONS = prevBunOptions;
      await manager.destroy();
      await rm(dir, { recursive: true, force: true });
    }
  });
});
