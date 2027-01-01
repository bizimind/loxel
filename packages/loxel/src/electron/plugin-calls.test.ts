import { describe, expect, mock, test } from "bun:test";

import type { PluginDataRequest } from "../api/plugin-data-model";
import { type Permissions, PermissionsSchema } from "../plugins/permissions";
import { PLUGIN_CALLS, type PluginCaller, callPlugin } from "./plugin-calls";
import { PluginStorage } from "./plugin-storage";

const LIST = ["gh", "pr", "list", "--json", "number"];

/** What each call needs, or null for one every plugin has. The list must name every call. */
const CASES: Record<string, { args: unknown; needs: Partial<Permissions> | null }> = {
  "storage.get": { args: { key: "k" }, needs: null },
  "storage.set": { args: { key: "k", value: "1" }, needs: null },
  "storage.remove": { args: { key: "k" }, needs: null },
  openPanel: { args: { panelId: "main", input: "null" }, needs: null },
  "worktrees.list": { args: {}, needs: { read: ["worktrees"] } },
  "git.status": { args: {}, needs: { read: ["git"] } },
  "git.log": { args: { limit: 5 }, needs: { read: ["git"] } },
  "files.read": { args: { path: "a.txt" }, needs: { read: ["files"] } },
  "files.list": { args: { path: "." }, needs: { read: ["files"] } },
  request: { args: { url: "https://api.example.com/" }, needs: { hosts: ["api.example.com"] } },
  openLink: { args: { url: "https://example.com/x" }, needs: { links: ["example.com"] } },
  "commands.run": { args: { name: "list" }, needs: { commands: { list: LIST } } },
};

/** Everything a plugin can be given, for finding out that one missing permission is enough. */
const EVERYTHING: Permissions = {
  read: ["worktrees", "git", "files"],
  hosts: ["api.example.com"],
  links: ["example.com"],
  commands: { list: LIST },
};

function without(needs: Partial<Permissions>): Permissions {
  return {
    ...EVERYTHING,
    ...(needs.hosts && { hosts: [] }),
    ...(needs.links && { links: [] }),
    ...(needs.commands && { commands: {} }),
    ...(needs.read && { read: EVERYTHING.read.filter((what) => !needs.read!.includes(what)) }),
  };
}

function caller(permissions: Partial<Permissions>) {
  return {
    id: "demo",
    plugin: {
      root: "/plugins/demo",
      manifest: {
        id: "demo",
        name: "Demo",
        version: "1.0.0",
        minLoxelVersion: "0.1.0",
        panels: [{ id: "main", title: "Main", icon: "puzzle", place: "editor", page: "x.html" }],
        permissions: PermissionsSchema.parse(permissions),
      },
    },
    page: {
      key: "k",
      pluginId: "demo",
      panelId: "main",
      worktree: null,
      worktreePath: "/wt",
      input: null,
    },
    // Its directory is never made: these tests don't look at what is kept.
    storage: new PluginStorage("/dev/null/plugins"),
    consumeActivation: () => true,
    open: mock(() => {}),
    readData: mock(async (_request: PluginDataRequest) => "data"),
    fetch: mock(async () => ({ status: 200, headers: {}, body: "" })),
  } satisfies PluginCaller;
}

test("every call has a case here", () => {
  expect(Object.keys(CASES).toSorted()).toEqual(Object.keys(PLUGIN_CALLS).toSorted());
});

describe.each(Object.entries(CASES).filter(([, { needs }]) => needs !== null))(
  "%s",
  (method, { args, needs }) => {
    test("works with only its permission", async () => {
      const allowed = caller(needs!);
      await callPlugin(method, args, allowed);
      const used = [allowed.readData, allowed.fetch, allowed.open].filter(
        (effect) => effect.mock.calls.length > 0,
      );
      expect(used).toHaveLength(1);
    });

    test("is refused with every other permission, and does nothing", async () => {
      const refused = caller(without(needs!));
      expect(callPlugin(method, args, refused)).rejects.toThrow("Not allowed");
      for (const effect of [refused.readData, refused.fetch, refused.open]) {
        expect(effect).not.toHaveBeenCalled();
      }
    });
  },
);

describe("calls", () => {
  test.each(["toString", "constructor", "__proto__", "files.write", 7, null])(
    "refuses the unknown call %p",
    async (method) => {
      expect(callPlugin(method, {}, caller(EVERYTHING))).rejects.toThrow("No such call");
    },
  );

  test("the worktree is the panel's, whatever the plugin sends", async () => {
    const plugin = caller({ read: ["git"] });
    expect(callPlugin("git.status", { worktree: "/other" }, plugin)).rejects.toThrow("Invalid");
    await callPlugin("git.status", {}, plugin);
    expect(plugin.readData.mock.calls).toEqual([[{ type: "git-status", worktree: "/wt" }]]);
  });

  test("a plugin sends a command's name and number, never the command", async () => {
    const plugin = caller({ commands: { list: LIST } });
    expect(
      callPlugin("commands.run", { name: "list", command: ["gh", "api"] }, plugin),
    ).rejects.toThrow("Invalid");
    expect(callPlugin("commands.run", { name: "constructor" }, plugin)).rejects.toThrow(
      "Not allowed",
    );
    await callPlugin("commands.run", { name: "list" }, plugin);
    expect(plugin.readData.mock.calls[0]).toMatchObject([{ command: LIST }]);
  });

  test("a link opens only on an approved host, and only after a click", async () => {
    const plugin = { ...caller({ links: ["example.com"] }), consumeActivation: () => false };
    const open = (url: string) => callPlugin("openLink", { url }, plugin);
    expect(open("https://evil.test/?data=1")).rejects.toThrow("not allowed to reach");
    expect(open("http://example.com/")).rejects.toThrow("https");
    expect(open("https://example.com/")).rejects.toThrow("right after a click");
  });

  test("a value that is too large is refused before it is parsed", async () => {
    const set = (value: unknown) => callPlugin("storage.set", { key: "k", value }, caller({}));
    expect(set("[".repeat(2_000_000))).rejects.toThrow("is too large");
    expect(set("{")).rejects.toThrow("is not JSON");
    expect(set({ not: "text" })).rejects.toThrow("Invalid");
  });

  test("a plugin opens only its own panels", () => {
    expect(
      callPlugin("openPanel", { panelId: "settings", input: "null" }, caller(EVERYTHING)),
    ).rejects.toThrow("No panel");
  });

  test("with no worktree open, calls about one say so", () => {
    const plugin = caller({ read: ["git"] });
    const home = { ...plugin, page: { ...plugin.page, worktreePath: null } };
    expect(callPlugin("git.status", {}, home)).rejects.toThrow("No worktree is open");
  });
});
