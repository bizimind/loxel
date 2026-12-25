import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { ServerNotification } from "@/api/notification-model";
import type { RunningTerminal } from "@/api/running-terminals-model";
import { type WorktreeTabs, WorktreeTabsSchema } from "@/api/tabs-model";
import {
  CENTER_LAYOUT_SCOPE,
  CENTER_LAYOUT_VERSION,
  layoutCanonicalKey,
  layoutSessionKey,
} from "@/lib/layout-key-schema";

import { type RouteContext, handleRequest } from "./routes";
import { putStore } from "./store-db";

const CALLER = "8570707d-0000-4000-8000-0000000000a1";
const IN_USE = "8570707d-0000-4000-8000-0000000000a2";
const OTHER = "8570707d-0000-4000-8000-0000000000a3";

type Panel = { contentComponent: string; title?: string; params?: Record<string, unknown> };

const leaf = (id: string, views: string[], activeView = views[0]) => ({
  type: "leaf",
  data: { id, views, activeView },
});

/** A center layout's row: `panels` in `groups`, the first group active. */
function row(
  panels: Record<string, Panel>,
  groups = [leaf("1", Object.keys(panels))],
  extra: object = {},
  version = CENTER_LAYOUT_VERSION,
): string {
  const grid = { root: { type: "branch", data: groups }, width: 1, height: 1 };
  return JSON.stringify({
    version,
    data: { grid, panels, activeGroup: groups[0]?.data.id, ...extra },
  });
}

const browser = (title: string, params: Record<string, unknown> = {}): Panel => ({
  contentComponent: "browser",
  title,
  params,
});
const terminal = (terminalId: string, title = "Terminal"): Panel => ({
  contentComponent: "terminal",
  title,
  params: { terminalId },
});

describe("GET /api/tabs", () => {
  let root: string;
  let terminals: RunningTerminal[];
  let notifications: ServerNotification[];
  let windowInUse: string | null;
  /** The worktree every window shows. */
  let shownWorktree: string | null;

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "loxel-tabs-")));
    const init = Bun.spawnSync(["git", "init", "-q"], { cwd: root });
    if (init.exitCode !== 0) throw new Error("git init failed");
    terminals = [];
    notifications = [];
    windowInUse = null;
    shownWorktree = null;
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function get(params: Record<string, string>): Promise<Response> {
    const ctx = {
      findProjectForPath: (path: string) =>
        path.startsWith(root) ? { cwd: root, isBare: false } : undefined,
      activeWindow: (id: string | null) => {
        const windowId = id === CALLER ? CALLER : windowInUse;
        return windowId && { windowId, worktreePath: shownWorktree };
      },
      listTerminals: async () => ({ terminals }),
      notifications: () => notifications,
    } as unknown as RouteContext;
    return handleRequest(new Request(`http://x/api/tabs?${new URLSearchParams(params)}`), ctx);
  }

  async function tabs(params: Record<string, string> = {}): Promise<WorktreeTabs> {
    const res = await get({ worktree: root, ...params });
    expect(res.status).toBe(200);
    return WorktreeTabsSchema.parse(await res.json());
  }

  const save = (windowId: string | null, value: string) =>
    putStore(
      windowId === null
        ? layoutCanonicalKey(CENTER_LAYOUT_SCOPE, root)
        : layoutSessionKey(windowId, CENTER_LAYOUT_SCOPE, root),
      value,
    );
  const running = (id: string, worktreePath: string | null, title?: string): RunningTerminal => ({
    id,
    worktreePath,
    cwd: "/",
    otherHostBuild: false,
    ...(title ? { title } : {}),
  });
  const notification = (source: ServerNotification["source"]): ServerNotification => ({
    id: crypto.randomUUID(),
    timestamp: 0,
    source,
    urgency: "normal",
  });

  test("lists each group's tabs in layout order, with their files, pages and status", async () => {
    terminals = [running("t1", root)];
    notifications = [
      notification({ kind: "terminal", panelId: "t1", worktreePath: root }),
      notification({ kind: "inbox", worktreePath: root }),
    ];
    const file = join(root, "a.ts");
    save(
      CALLER,
      row(
        {
          "terminal-t1": terminal("t1", "dev"),
          // Restarted: its panel keeps the first terminal's id.
          "terminal-t0": terminal("t9"),
          [`codeeditor-${file}`]: {
            contentComponent: "codeEditor",
            title: "a.ts",
            params: { filePath: file, worktreePath: root },
          },
          "browser-b1": browser("App", { url: "http://localhost:5173/", faviconUrl: "x" }),
        },
        [
          leaf("2", [`codeeditor-${file}`, "terminal-t1"], "terminal-t1"),
          leaf("5", ["browser-b1"]),
        ],
        { floatingGroups: [{ data: { id: "7", views: ["terminal-t0"] }, position: {} }] },
      ),
    );

    expect(await tabs({ windowId: CALLER })).toEqual({
      worktree: root,
      windowId: CALLER,
      shown: false,
      maximized: null,
      layout: { arrange: "left-to-right", children: [{ group: "g2" }, { group: "g5" }] },
      floating: ["g7"],
      tabs: [
        {
          id: `codeeditor-${file}`,
          type: "code-editor",
          source: "file",
          title: "a.ts",
          active: false,
          visible: false,
          group: "g2",
          filePath: file,
        },
        {
          id: "terminal-t1",
          type: "terminal",
          title: "dev",
          active: true,
          visible: true,
          group: "g2",
          running: true,
          unread: true,
        },
        {
          id: "browser-b1",
          type: "browser",
          title: "App",
          active: false,
          visible: true,
          group: "g5",
          url: "http://localhost:5173/",
          unread: false,
        },
        {
          id: "terminal-t0",
          type: "terminal",
          title: "Terminal",
          active: false,
          visible: false,
          group: "g7",
          running: false,
          unread: false,
        },
      ],
    });
  });

  test("shows how nested splits are arranged, without splits of one part", async () => {
    const layoutOf = async (root: object, orientation: string) => {
      const saved = { ...JSON.parse(row({})), maximizedGroup: undefined };
      save(CALLER, JSON.stringify({ ...saved, data: { grid: { root, orientation }, panels: {} } }));
      return (await tabs()).layout;
    };
    const branch = (...data: object[]) => ({ type: "branch", data });
    const [a, b, c] = [leaf("1", []), leaf("2", []), leaf("3", [])];

    expect(await layoutOf(branch(a, branch(b, c)), "HORIZONTAL")).toEqual({
      arrange: "left-to-right",
      children: [
        { group: "g1" },
        { arrange: "top-to-bottom", children: [{ group: "g2" }, { group: "g3" }] },
      ],
    });
    expect(await layoutOf(branch(branch(a, b), c), "VERTICAL")).toEqual({
      arrange: "top-to-bottom",
      children: [
        { arrange: "left-to-right", children: [{ group: "g1" }, { group: "g2" }] },
        { group: "g3" },
      ],
    });
    // The middle split has one part, so its parts are side by side with `a`.
    expect(await layoutOf(branch(a, branch(branch(b, c))), "HORIZONTAL")).toEqual({
      arrange: "left-to-right",
      children: [{ group: "g1" }, { group: "g2" }, { group: "g3" }],
    });
    expect(await layoutOf(branch(a), "HORIZONTAL")).toEqual({ group: "g1" });
    expect(await layoutOf(branch(), "HORIZONTAL")).toBeNull();
  }, 30_000);

  test("names each kind of panel, and drops one Loxel no longer has", async () => {
    const components = ["editor", "excalidraw", "virtualDocument", "diff", "patchDiff", "compare"];
    const panels = [...components, "localDb", "codingAgent"].map((contentComponent) => [
      contentComponent,
      { contentComponent },
    ]);
    save(CALLER, row(Object.fromEntries(panels)));
    const named = (await tabs()).tabs.map(({ type, source }) => (source ? [type, source] : [type]));
    expect(named).toEqual([
      ["markdown-editor"],
      ["drawing"],
      ["code-editor", "virtual"],
      ["diff", "git"],
      ["diff", "patch"],
      ["diff", "files"],
      ["database"],
    ]);
  });

  test("says whether the window shows the worktree, and the group maximized there", async () => {
    const state = async () => {
      const { shown, maximized } = await tabs({ windowId: CALLER });
      return { shown, maximized };
    };
    const panels = { b: browser("App") };
    save(CALLER, JSON.stringify({ ...JSON.parse(row(panels)), maximizedGroup: "1" }));
    expect(await state()).toEqual({ shown: false, maximized: null });
    shownWorktree = root;
    expect(await state()).toEqual({ shown: true, maximized: "g1" });
    save(CALLER, row(panels));
    expect(await state()).toEqual({ shown: true, maximized: null });
  });

  test("leaves incognito tabs out", async () => {
    save(
      CALLER,
      row({
        "browser-secret": browser("Incognito", { url: "", incognito: true }),
        "browser-b1": browser("App"),
      }),
    );
    expect((await tabs()).tabs.map((tab) => tab.id)).toEqual(["browser-b1"]);
  });

  test("prefers the caller's window, then the one in use, then the last saved, then a closed one's", async () => {
    const shown = async (windowId?: string) => {
      const { windowId: from, tabs: listed } = await tabs(windowId ? { windowId } : {});
      return [from, listed.map((tab) => tab.title)];
    };
    expect(await shown(CALLER)).toEqual([null, []]);

    save(null, row({ b: browser("closed") }));
    expect(await shown(CALLER)).toEqual([null, ["closed"]]);
    save(OTHER, row({ b: browser("other") }));
    expect(await shown(CALLER)).toEqual([OTHER, ["other"]]);
    save(IN_USE, row({ b: browser("in use") }));
    windowInUse = IN_USE;
    expect(await shown(CALLER)).toEqual([IN_USE, ["in use"]]);
    save(CALLER, row({ b: browser("caller") }));
    expect(await shown(CALLER)).toEqual([CALLER, ["caller"]]);
    expect(await shown()).toEqual([IN_USE, ["in use"]]);
    // Every request lists the worktrees with git, which is slow on a busy machine.
  }, 30_000);

  test("skips a layout no window would restore", async () => {
    save(CALLER, row({ b: browser("old") }, undefined, {}, CENTER_LAYOUT_VERSION + 1));
    save(IN_USE, "not json");
    save(OTHER, row({ b: browser("other") }));
    expect((await tabs({ windowId: CALLER })).windowId).toBe(OTHER);
  });

  test("adds the worktree's terminals whose tabs no window has created yet", async () => {
    save(CALLER, row({ "terminal-t1": terminal("t1") }));
    save(OTHER, row({ "terminal-t2": terminal("t2") }));
    terminals = [
      running("t1", root),
      running("t2", root, "Terminal"),
      running("t3", root, "claude"),
      running("t4", "/elsewhere", "Terminal"),
      running("t5", null, "Terminal"),
      // Started by its panel: a restarted terminal whose panel is not saved with it yet.
      running("t6", root),
    ];
    const listed = (await tabs({ windowId: CALLER })).tabs;
    expect(listed.map((tab) => tab.id)).toEqual(["terminal-t1", "terminal-t3"]);
    expect(listed[1]).toEqual({
      id: "terminal-t3",
      type: "terminal",
      title: "claude",
      active: false,
      visible: false,
      group: null,
      running: true,
      unread: false,
    });
  });

  test("takes any path in the worktree, and refuses one in no project", async () => {
    mkdirSync(join(root, "src"));
    expect((await tabs({ worktree: join(root, "src") })).worktree).toBe(root);
    expect((await get({ worktree: realpathSync(tmpdir()) })).status).toBe(404);
    expect((await get({})).status).toBe(400);
  });
});
