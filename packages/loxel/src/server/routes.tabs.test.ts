import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ensureWorktreeId } from "@bizimind/wt/lib";

import type { ServerNotification } from "@/api/notification-model";
import { type WindowTab, type WindowTabs, WorktreeTabsSchema } from "@/api/tabs-model";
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

describe("GET /api/tabs", () => {
  let root: string;
  let asked: Array<{ wtPath: string; windowId: string | null }>;
  let answer: () => Promise<{ windowId: string; answer: WindowTabs } | null>;
  let notifications: ServerNotification[];

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "loxel-tabs-")));
    const init = Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    if (init.exitCode !== 0) throw new Error("git init failed");
    asked = [];
    answer = async () => null;
    notifications = [];
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function get(params: Record<string, string>): Promise<Response> {
    const running = { id: "t1", worktreePath: root, cwd: root, otherHostBuild: false };
    const ctx = {
      findProjectForPath: (path: string) =>
        path.startsWith(root) ? { cwd: root, isBare: false } : undefined,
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

describe("WindowTabsRequests", () => {
  function ask(timeoutMs?: number) {
    const requests = new WindowTabsRequests<string>(timeoutMs);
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
