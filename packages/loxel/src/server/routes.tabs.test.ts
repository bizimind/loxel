import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureWorktreeId } from "@bizimind/wt/lib";

import type { ServerNotification } from "@/api/notification-model";
import type { TabsCommand, TabsCommandResult } from "@/api/tabs-command-model";
import {
  type WindowTab,
  type WindowTabs,
  WindowTabsSchema,
  WorktreeTabsSchema,
} from "@/api/tabs-model";
import { parseLoxelLink } from "@/loxel-link";

import { type RouteContext, handleRequest } from "./routes";
import { WindowTabsRequests } from "./window-tabs-requests";

const tab = (id: string, type: string, extra: Partial<WindowTab> = {}): WindowTab => ({
  id,
  type,
  title: id,
  active: false,
  visible: true,
  group: "g1",
  ...extra,
});
const answerOf = (...tabs: WindowTab[]): WindowTabs => ({
  shown: true,
  maximized: null,
  layout: { group: "g1" },
  tabs,
});

/** An empty repository, for the worktree a request names. */
let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "loxel-tabs-")));
  const init = Bun.spawnSync(["git", "init", "-q"], { cwd: root });
  if (init.exitCode !== 0) throw new Error("git init failed");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const findProjectForPath = (path: string) =>
  path.startsWith(root) ? { cwd: root, isBare: false } : undefined;

describe("GET /api/tabs", () => {
  let asked: Array<{ wtPath: string; windowId: string | null }>;
  let answer: () => Promise<{ windowId: string; answer: WindowTabs } | null>;
  let notifications: ServerNotification[];

  beforeEach(() => {
    asked = [];
    answer = async () => null;
    notifications = [];
  });

  function get(params: Record<string, string>): Promise<Response> {
    const running = { id: "t1", worktreePath: root, cwd: root, otherHostBuild: false };
    const ctx = {
      findProjectForPath,
      askWindowTabs: (wtPath: string, windowId: string | null) => {
        asked.push({ wtPath, windowId });
        return answer();
      },
      listTerminals: async () => ({ terminals: [running] }),
      notifications: () => notifications,
    } as unknown as RouteContext;
    return handleRequest(new Request(`http://x/api/tabs?${new URLSearchParams(params)}`), ctx);
  }

  test("links to the worktree and each tab once the worktree has a wt-id", async () => {
    const id = "codeeditor-/repo/a b.ts";
    answer = async () => ({ windowId: "w1", answer: answerOf(tab(id, "code-editor")) });
    const links = async () => {
      const res = await get({ worktree: root });
      const { link, tabs } = WorktreeTabsSchema.parse(await res.json());
      return [link, ...tabs.map((listed) => listed.link)];
    };
    expect(await links()).toEqual([undefined, undefined]);

    Bun.spawnSync(["git", "config", "extensions.worktreeConfig", "true"], { cwd: root });
    const worktreeId = await ensureWorktreeId({ repoPath: root, path: root });
    expect((await links()).map((link) => parseLoxelLink(link!))).toEqual([
      { worktreeId, tabId: null },
      { worktreeId, tabId: id },
    ]);
  });

  test("asks the caller's window about the worktree, and adds the status of its tabs", async () => {
    const source = { kind: "terminal", panelId: "t1", worktreePath: root } as const;
    notifications = [{ id: "n", timestamp: 0, source, urgency: "normal" }];
    const file = tab("a.ts", "code-editor", { source: "file", filePath: "/a.ts" });
    const page = tab("page", "browser", { url: "http://localhost/" });
    const tabs = answerOf(
      file,
      page,
      tab("terminal-t1", "terminal", { terminalId: "t1" }),
      tab("terminal-t0", "terminal", { terminalId: "ended" }),
    );
    answer = async () => ({ windowId: "w1", answer: tabs });

    mkdirSync(join(root, "src"));
    const res = await get({ worktree: join(root, "src"), windowId: "w1" });
    expect(res.status).toBe(200);
    expect(asked).toEqual([{ wtPath: root, windowId: "w1" }]);
    expect(await res.json()).toEqual({
      ...tabs,
      worktree: root,
      windowId: "w1",
      tabs: [
        file,
        { ...page, unread: false },
        { ...tab("terminal-t1", "terminal"), running: true, unread: true },
        { ...tab("terminal-t0", "terminal"), running: false, unread: false },
      ],
    });
  });

  test("fails with no window open, or one that does not answer", async () => {
    const none = await get({ worktree: root });
    expect(none.status).toBe(503);
    expect(await none.json()).toEqual({ error: "No Loxel window is open" });

    answer = () => Promise.reject(new Error("The Loxel window did not answer in time"));
    const late = await get({ worktree: root });
    expect(late.status).toBe(504);
    expect(await late.json()).toEqual({ error: "The Loxel window did not answer in time" });
  });

  test("refuses a path in no project, without asking a window", async () => {
    expect((await get({ worktree: realpathSync(tmpdir()) })).status).toBe(404);
    expect((await get({})).status).toBe(400);
    expect(asked).toEqual([]);
  });
});

describe("POST /api/tabs", () => {
  let asked: Array<[string, string | null, TabsCommand]>;
  let result: () => Promise<TabsCommandResult | null>;
  const focus: TabsCommand = { action: "focus", tab: "diff" };

  beforeEach(() => {
    asked = [];
    result = async () => ({ failures: [] });
  });

  function post(body: unknown): Promise<Response> {
    const ctx = {
      findProjectForPath,
      runTabsCommand: (...args: [string, string | null, TabsCommand]) => {
        asked.push(args);
        return result();
      },
    } as unknown as RouteContext;
    const init = { method: "POST", body: JSON.stringify(body) };
    return handleRequest(new Request("http://x/api/tabs", init), ctx);
  }

  test("has the caller's window run the command, and passes on what it refused", async () => {
    result = async () => ({ failures: ["no open tab diff in this worktree"] });
    const res = await post({ worktree: root, windowId: "w1", command: focus });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ failures: ["no open tab diff in this worktree"] });
    expect(asked).toEqual([[root, "w1", focus]]);
  });

  test("fails with no window open, or one that does not answer", async () => {
    result = async () => null;
    expect((await post({ worktree: root, command: focus })).status).toBe(503);
    result = () => Promise.reject(new Error("The Loxel window did not answer in time"));
    expect((await post({ worktree: root, command: focus })).status).toBe(504);
  });

  test("refuses a malformed command, and a path in no project, without asking a window", async () => {
    const worktree = realpathSync(tmpdir());
    const both = { group: "g1", before: "diff" };
    for (const command of [
      undefined,
      { action: "explode" },
      { action: "close", tabs: [] },
      { action: "move", tab: "diff", target: both },
    ]) {
      expect((await post({ worktree, command })).status).toBe(400);
    }
    expect((await post({ worktree, command: focus })).status).toBe(404);
    expect(asked).toEqual([]);
  });
});

describe("WindowTabsRequests", () => {
  function ask(timeoutMs = 60_000) {
    const requests = new WindowTabsRequests<string, WindowTabs>(WindowTabsSchema, {
      timeoutMs,
      unreadable: "could not read its layout",
    });
    const sent: string[] = [];
    const answer = requests.ask("w1", (id) => sent.push(id));
    return { requests, answer, requestId: sent[0]! };
  }

  test("takes the answer of the window it asked only", async () => {
    const { requests, answer, requestId } = ask();
    requests.answer("w2", requestId, answerOf(tab("theirs", "media")));
    requests.windowClosed("w2");
    requests.answer("w1", requestId, answerOf(tab("mine", "media")));
    expect((await answer).tabs.map(({ id }) => id)).toEqual(["mine"]);
  });

  test("fails when the window cannot read its layout, closes, or stays silent", async () => {
    const unreadable = ask();
    unreadable.requests.answer("w1", unreadable.requestId, null);
    expect(unreadable.answer).rejects.toThrow("could not read its layout");

    const closed = ask();
    closed.requests.windowClosed("w1");
    expect(closed.answer).rejects.toThrow("closed before it answered");

    expect(ask(0).answer).rejects.toThrow("did not answer in time");
  });
});
