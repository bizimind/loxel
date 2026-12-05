import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { realpathSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserControlResult } from "@/api/browser-control-model";
import type { WsMessage } from "@/api/ws-protocol";

import { BrowserControlRequests } from "./browser-control-requests";
import type { ActiveWindow, RouteContext } from "./routes";
import { handleRequest } from "./routes";

const ALLOWED: BrowserControlResult = {
  status: "allowed",
  endpoint: { http: "http://127.0.0.1:1/t/", ws: "ws://127.0.0.1:1/t/devtools/browser/b" },
};

describe("browser control routes", () => {
  let root: string;
  let ctx: RouteContext;
  let window: ActiveWindow | null;
  let sent: Array<{ windowId: string | null; msg: WsMessage }>;
  let worktreeSent: Array<{ windowId: string | null; msg: WsMessage | null; primary: WsMessage }>;
  let showsWorktree: boolean;
  let ended: string[];

  beforeEach(async () => {
    root = realpathSync(await mkdtemp(join(tmpdir(), "loxel-control-")));
    window = { windowId: "w1", worktreePath: null };
    sent = [];
    worktreeSent = [];
    showsWorktree = false;
    ended = [];
    ctx = {
      broadcastToSubscribers: () => {},
      broadcastToProject: () => {},
      broadcastAll: () => {},
      sendToActiveWindow: (windowId, msg) => {
        if (!window) return false;
        sent.push({ windowId, msg });
        return true;
      },
      sendToWorktreeWindows: (_wtPath, windowId, msg, primary) => {
        if (!showsWorktree) return false;
        worktreeSent.push({ windowId, msg, primary });
        return true;
      },
      externalFolderConflict: () => null,
      getProject: () => undefined,
      findProjectForPath: () => undefined,
      getWorktreeResources: () => undefined,
      suspendWorktreeWatchers: async () => async () => {},
      completeWorktreeRemoval: () => {},
      resolveFilePath: () => null,
      initializeProject: async () => ({ project: {} as never, worktrees: [] }),
      teardownProject: () => {},
      isShuttingDown: () => false,
      resolveSchema: async () => ({}),
      schemaConsent: {} as never,
      ensureSchemas: async () => {},
      updateYamlSchemas: () => {},
      updateTomlSchemas: () => {},
      formatContent: async () => ({ content: null }),
      getDetectedFormatters: () => [],
      activeWindow: () => window,
      homeDrafts: {} as never,
      startTerminal: async () => {},
      listTerminals: async () => ({ terminals: [] }),
      queueForWindow: () => "full",
      dropQueuedTerminal: () => {},
      agentTerminals: {} as never,
      agentTerminalPolicy: () => "run",
      browserControl: new BrowserControlRequests({
        liveTerminals: () => ["t1"],
        onTerminalEnded: (id) => ended.push(id),
      }),
    };
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function post(path: string, body: unknown): Promise<Response> {
    const req = new Request(`http://127.0.0.1:7434${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return handleRequest(req, ctx);
  }

  const ask = (body: unknown) => post("/api/browser-control", body);
  const answer = (body: unknown) => post("/api/browser-control/answer", body);
  const status = (id: string) =>
    handleRequest(new Request(`http://127.0.0.1:7434/api/browser-control/${id}`), ctx);

  async function requestIdOf(res: Response): Promise<string> {
    expect(res.status).toBe(202);
    const body: unknown = await res.json();
    if (typeof body !== "object" || body === null || !("requestId" in body)) {
      throw new Error("Expected a requestId");
    }
    return String(body.requestId);
  }

  function registerRootAsProject(): void {
    const result = Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    if (result.exitCode !== 0) throw new Error("git init failed");
    ctx.findProjectForPath = () => ({ cwd: root, isBare: false }) as never;
  }

  test("asks the window in use, then answers the CLI with the window's answer", async () => {
    const requestId = await requestIdOf(
      await ask({
        url: "https://example.com",
        windowId: "w1",
        terminalId: "t1",
        placement: { split: "right" },
        focus: false,
      }),
    );
    expect(sent).toEqual([
      {
        windowId: "w1",
        msg: {
          type: "browser_control_request",
          data: {
            requestId,
            wtPath: null,
            url: "https://example.com",
            terminalId: "t1",
            placement: { split: "right" },
            focus: false,
          },
        },
      },
    ]);
    expect(await (await status(requestId)).json()).toEqual({ status: "pending" });

    expect((await answer({ requestId, result: ALLOWED })).status).toBe(200);
    expect(await (await status(requestId)).json()).toEqual(ALLOWED);
    // Answered once only.
    expect((await answer({ requestId, result: ALLOWED })).status).toBe(404);
    expect(ended).toEqual([]);
  });

  test("an unknown request is a 404, to read or to answer", async () => {
    expect((await status("nope")).status).toBe(404);
    expect((await answer({ requestId: "nope", result: ALLOWED })).status).toBe(404);
    expect((await answer({ requestId: "nope", result: { status: "maybe" } })).status).toBe(400);
  });

  test("goes to the one window in use among those showing the worktree", async () => {
    registerRootAsProject();
    showsWorktree = true;
    const requestId = await requestIdOf(await ask({ tab: "Docs", wtPath: root, windowId: "w2" }));
    expect(worktreeSent).toEqual([
      {
        windowId: "w2",
        msg: null,
        primary: {
          type: "browser_control_request",
          data: { requestId, wtPath: root, tab: "Docs" },
        },
      },
    ]);
    expect(sent).toEqual([]);
  });

  test("a worktree no window shows is asked about in the window in use", async () => {
    registerRootAsProject();
    await requestIdOf(await ask({ url: "https://example.com", wtPath: root }));
    expect(sent).toHaveLength(1);
  });

  test("an incognito page is asked about in the window in use only", async () => {
    registerRootAsProject();
    showsWorktree = true;
    await requestIdOf(await ask({ url: "https://example.com", wtPath: root, incognito: true }));
    expect(worktreeSent).toEqual([]);
    expect(sent[0]?.msg).toMatchObject({ data: { incognito: true } });
  });

  test("with no window, replies 503 and keeps nothing", async () => {
    window = null;
    const res = await ask({ url: "https://example.com" });
    expect(res.status).toBe(503);
    expect(sent).toEqual([]);
    // Nothing kept: the cap still has room for 100 more.
    window = { windowId: "w1", worktreePath: null };
    for (let i = 0; i < 100; i++) await requestIdOf(await ask({ url: "https://example.com" }));
    expect((await ask({ url: "https://example.com" })).status).toBe(429);
  });

  test("rejects malformed requests", async () => {
    for (const body of [
      {},
      { url: "https://example.com", tab: "Docs" },
      { url: "file:///etc/passwd" },
      { url: 3 },
      { tab: "" },
      { tab: "x".repeat(201) },
      { tab: "Docs", focus: "no" },
      { tab: "Docs", incognito: "yes" },
      { tab: "Docs", terminalId: "t".repeat(101) },
      { tab: "Docs", terminalId: 1 },
      { tab: "Docs", windowId: 1 },
      { tab: "Docs", placement: { split: "sideways" } },
    ]) {
      expect((await ask(body)).status).toBe(400);
    }
    expect((await ask({ tab: "Docs", wtPath: root })).status).toBe(404);
    expect(sent).toEqual([]);
  });

  test("a terminal allowed control that ended meanwhile is reported at once", async () => {
    const requestId = await requestIdOf(await ask({ tab: "Docs", terminalId: "gone" }));
    await answer({ requestId, result: ALLOWED });
    expect(ended).toEqual(["gone"]);
  });

  test("answers a terminal's grant endpoint once it is allowed", async () => {
    const endpointOf = (terminalId: string) =>
      handleRequest(
        new Request(`http://127.0.0.1:7434/api/browser-control/terminal/${terminalId}`),
        ctx,
      );
    const none = await endpointOf("t1");
    expect(none.status).toBe(404);
    expect(await none.json()).toEqual({ error: "This terminal controls no browser tab" });

    const requestId = await requestIdOf(await ask({ tab: "Docs", terminalId: "t1" }));
    expect((await endpointOf("t1")).status).toBe(404);
    await answer({ requestId, result: ALLOWED });
    const found = await endpointOf("t1");
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ endpoint: "http://127.0.0.1:1/t/" });
    expect((await endpointOf("t2")).status).toBe(404);
    expect((await endpointOf("%E0%A4%A")).status).toBe(400);
  });

  test("says what is wrong with a malformed request", async () => {
    const message = async (body: unknown) => {
      const res = await ask(body);
      expect(res.status).toBe(400);
      const reply: unknown = await res.json();
      return typeof reply === "object" && reply !== null && "error" in reply ? reply.error : null;
    };
    expect(await message({})).toBe("Give one of url or tab");
    expect(await message({ url: "https://example.com", tab: "Docs" })).toBe(
      "Give one of url or tab",
    );
    expect(await message({ url: "file:///etc/passwd" })).toBe(
      "Invalid URL — only http and https URLs are supported",
    );
    expect(await message({ tab: "x".repeat(201) })).toBe("tab must be at most 200 characters");
    expect(await message({ tab: "Docs", focus: "no" })).toBe("focus must be a boolean");
  });
});
