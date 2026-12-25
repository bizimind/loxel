import { describe, expect, test } from "bun:test";

import { formatPageId } from "./api/browser-page-id";
import { BROWSER_USE_COMMANDS } from "./api/browser-use-model";
import {
  BROWSER_USE_USAGE,
  parseBrowserUseArgs,
  parseGroupArgs,
  parseOpenArgs,
  parseTabsArgs,
  parseTerminalArgs,
  planOpens,
} from "./cli-args";

const BASE = "/home/me/repo";

/** The terminal request of `loxel terminal <args>`, without the placement. */
const terminal = (args: string[], baseDir: string) => parseTerminalArgs(args, baseDir).terminal;

describe("parseTerminalArgs", () => {
  test("no arguments opens a shell in the current directory", () => {
    expect(terminal([], BASE)).toEqual({ cwd: BASE });
  });

  test("a single command argument is used verbatim as a shell command line", () => {
    expect(terminal(["cd src && make"], BASE)).toEqual({ cwd: BASE, command: "cd src && make" });
  });

  test("several command arguments are quoted only where needed, keeping the command word bare", () => {
    expect(terminal(["--", "claude", "Fix the tests", "--model", "it's"], BASE)).toEqual({
      cwd: BASE,
      command: `claude 'Fix the tests' --model 'it'\\''s'`,
    });
    expect(terminal(["echo", "~/x", "$HOME", "*.ts", "a;b", ""], BASE)).toEqual({
      cwd: BASE,
      command: `echo '~/x' '$HOME' '*.ts' 'a;b' ''`,
    });
  });

  test("flags stop at the first non-flag so the command keeps its own flags", () => {
    expect(terminal(["--title", "agent", "claude", "--resume"], BASE)).toEqual({
      cwd: BASE,
      command: "claude --resume",
      title: "agent",
    });
  });

  test("resolves a relative cwd and accepts --flag=value", () => {
    expect(terminal(["--cwd=.worktrees/feat", "--title=t"], BASE)).toEqual({
      cwd: "/home/me/repo/.worktrees/feat",
      title: "t",
    });
    expect(terminal(["--cwd", "/tmp/x"], BASE)).toEqual({ cwd: "/tmp/x" });
  });

  test("a bare -- means no command, and a command after -- may start with a dash", () => {
    expect(terminal(["--"], BASE)).toEqual({ cwd: BASE });
    expect(terminal(["--", "-v"], BASE)).toEqual({ cwd: BASE, command: "-v" });
    expect(terminal(["--", "--cwd", "x"], BASE)).toEqual({ cwd: BASE, command: "--cwd x" });
  });

  test("rejects unknown options and missing values", () => {
    expect(() => parseTerminalArgs(["--size", "10"], BASE)).toThrow("unknown option --size");
    expect(() => parseTerminalArgs(["--cwd"], BASE)).toThrow("--cwd needs a value");
  });

  test("reads layout flags before the command", () => {
    expect(
      parseTerminalArgs(["--split", "down", "--title=dev", "--", "pnpm", "dev"], BASE),
    ).toEqual({
      terminal: { cwd: BASE, command: "pnpm dev", title: "dev" },
      placement: { split: "down" },
    });
    expect(parseTerminalArgs(["--group", "server", "--replace"], BASE)).toEqual({
      terminal: { cwd: BASE },
      placement: { group: { name: "server", path: "/home/me/repo/server" }, replace: true },
    });
  });

  test("leaves layout flags after the command to the command", () => {
    expect(parseTerminalArgs(["git", "log", "--split", "x"], BASE)).toEqual({
      terminal: { cwd: BASE, command: "git log --split x" },
    });
  });
});

describe("parseOpenArgs", () => {
  test("a target alone has no placement", () => {
    expect(parseOpenArgs(["src/app.ts"], BASE)).toEqual({ targets: ["src/app.ts"] });
  });

  test("layout flags go before or after the target", () => {
    expect(parseOpenArgs(["--split", "right", "src/app.ts"], BASE)).toEqual({
      targets: ["src/app.ts"],
      placement: { split: "right" },
    });
    expect(parseOpenArgs(["https://example.com", "--split=up"], BASE)).toEqual({
      targets: ["https://example.com"],
      placement: { split: "up" },
    });
  });

  test("--group keeps the tab name and resolves it as a path against the base directory", () => {
    expect(parseOpenArgs(["a.ts", "--group", "src/b.ts", "--split", "left"], BASE)).toEqual({
      targets: ["a.ts"],
      placement: { group: { name: "src/b.ts", path: "/home/me/repo/src/b.ts" }, split: "left" },
    });
    expect(parseOpenArgs(["--group=Terminal 2", "a.ts"], BASE).placement).toEqual({
      group: { name: "Terminal 2", path: "/home/me/repo/Terminal 2" },
    });
  });

  test("a bare - is a target", () => {
    expect(parseOpenArgs(["-"], BASE)).toEqual({ targets: ["-"] });
  });

  test("a target starting with a dash goes after --", () => {
    expect(parseOpenArgs(["--replace", "--", "-notes.md"], BASE)).toEqual({
      targets: ["-notes.md"],
      placement: { replace: true },
    });
  });

  test("rejects bad layout flags", () => {
    expect(() => parseOpenArgs(["--split", "middle", "a.ts"], BASE)).toThrow(
      "--split must be one of right, left, up, down",
    );
    expect(() => parseOpenArgs(["--split", "up", "--replace", "a.ts"], BASE)).toThrow(
      "--split and --replace cannot be combined",
    );
    expect(() => parseOpenArgs(["--replace=yes", "a.ts"], BASE)).toThrow(
      "--replace takes no value",
    );
    expect(() => parseOpenArgs(["--group=", "a.ts"], BASE)).toThrow("--group needs a tab title");
    expect(() => parseOpenArgs(["--help"], BASE)).toThrow("unknown option --help\nusage: loxel");
  });

  test("--incognito takes URLs only", () => {
    expect(parseOpenArgs(["--incognito", "https://x.dev"], BASE)).toEqual({
      targets: ["https://x.dev"],
      incognito: true,
    });
    expect(parseOpenArgs(["https://x.dev"], BASE).incognito).toBeUndefined();
    expect(() => parseOpenArgs(["--incognito", "https://x.dev", "a.md"], BASE)).toThrow(
      "--incognito opens http and https URLs only",
    );
    expect(() => parseOpenArgs(["--incognito=1", "https://x.dev"], BASE)).toThrow(
      "--incognito takes no value",
    );
    expect(() => parseTerminalArgs(["--incognito"], BASE)).toThrow("unknown option --incognito");
  });

  test("focus is unset unless a flag names it", () => {
    expect(parseOpenArgs(["a.ts"], BASE).focus).toBeUndefined();
    expect(parseOpenArgs(["a.ts", "--focus"], BASE)).toEqual({ targets: ["a.ts"], focus: true });
    expect(parseOpenArgs(["--no-focus", "--split=up", "a.ts"], BASE)).toEqual({
      targets: ["a.ts"],
      placement: { split: "up" },
      focus: false,
    });
    expect(parseTerminalArgs(["--no-focus", "--", "make"], BASE)).toEqual({
      terminal: { cwd: BASE, command: "make" },
      focus: false,
    });
  });

  test("rejects conflicting or valued focus flags", () => {
    expect(() => parseOpenArgs(["--focus", "--no-focus", "a.ts"], BASE)).toThrow(
      "--focus and --no-focus cannot be combined",
    );
    expect(() => parseTerminalArgs(["--no-focus", "--focus"], BASE)).toThrow(
      "--focus and --no-focus cannot be combined",
    );
    expect(() => parseOpenArgs(["--focus=yes", "a.ts"], BASE)).toThrow("--focus takes no value");
  });

  test("needs a target", () => {
    expect(() => parseOpenArgs(["--replace"], BASE)).toThrow("missing file, folder or URL");
  });

  test("takes several targets in order, with flags anywhere among them", () => {
    expect(parseOpenArgs(["a.md", "b.md", "https://example.com"], BASE)).toEqual({
      targets: ["a.md", "b.md", "https://example.com"],
    });
    expect(parseOpenArgs(["a.md", "--split", "right", "b.md", "--no-focus", "c.md"], BASE)).toEqual(
      { targets: ["a.md", "b.md", "c.md"], placement: { split: "right" }, focus: false },
    );
    expect(parseOpenArgs(["a.md", "--", "-b.md", "--split"], BASE)).toEqual({
      targets: ["a.md", "-b.md", "--split"],
    });
  });

  test("--replace takes one target, since each would close the tab of the one before", () => {
    expect(() => parseOpenArgs(["--replace", "a.md", "b.md"], BASE)).toThrow(
      "--replace takes one target, got 2",
    );
    expect(parseOpenArgs(["--replace", "a.md"], BASE)).toEqual({
      targets: ["a.md"],
      placement: { replace: true },
    });
  });

  test("--worktree resolves against the base directory", () => {
    expect(parseOpenArgs(["a.md", "--worktree", ".worktrees/x"], BASE)).toEqual({
      targets: ["a.md"],
      worktree: "/home/me/repo/.worktrees/x",
    });
    expect(parseOpenArgs(["--worktree=/wt", "a.md"], BASE).worktree).toBe("/wt");
    expect(() => parseOpenArgs(["--worktree=", "a.md"], BASE)).toThrow("--worktree needs a path");
    expect(() => parseOpenArgs(["a.md", "--worktree"], BASE)).toThrow("--worktree needs a value");
  });

  test("--browser-use asks for a page to open, with the open flags of a plain URL", () => {
    expect(parseOpenArgs(["--browser-use", "https://x.dev"], BASE)).toEqual({
      control: { url: "https://x.dev" },
    });
    expect(
      parseOpenArgs(
        ["https://x.dev", "--browser-use", "--split=right", "--no-focus", "--incognito"],
        BASE,
      ),
    ).toEqual({
      control: { url: "https://x.dev" },
      placement: { split: "right" },
      focus: false,
      incognito: true,
    });
    expect(
      parseOpenArgs(["--browser-use", "--worktree=/wt", "--", "http://localhost:3000"], BASE),
    ).toEqual({ control: { url: "http://localhost:3000" }, worktree: "/wt" });
  });

  test("--browser-use --tab asks for an open tab, which takes no layout flags", () => {
    expect(
      parseOpenArgs(["--browser-use", "--tab", "Docs", "--worktree", "/wt", "--focus"], BASE),
    ).toEqual({ control: { tab: "Docs" }, worktree: "/wt", focus: true });
    expect(parseOpenArgs(["--browser-use", "--tab=https://x.dev/a"], BASE)).toEqual({
      control: { tab: "https://x.dev/a" },
    });
    for (const flag of ["--split=up", "--replace", "--group=a", "--incognito"]) {
      expect(() => parseOpenArgs(["--browser-use", "--tab", "Docs", flag], BASE)).toThrow(
        "--tab names an open tab",
      );
    }
    expect(() => parseOpenArgs(["--browser-use", "--tab="], BASE)).toThrow(
      "--tab needs a tab title",
    );
  });

  test("--browser-use takes exactly one URL, or --tab, and no files or folders", () => {
    expect(() => parseOpenArgs(["--browser-use"], BASE)).toThrow(
      "--browser-use needs a URL or --tab <tab>\nusage: loxel",
    );
    expect(() => parseOpenArgs(["--browser-use", "https://a.dev", "https://b.dev"], BASE)).toThrow(
      "--browser-use takes one URL, got 2",
    );
    expect(() => parseOpenArgs(["--browser-use", "--tab", "Docs", "https://a.dev"], BASE)).toThrow(
      "--browser-use takes a URL or --tab, not both",
    );
    for (const target of ["a.md", ".", "file:///etc/hosts"]) {
      expect(() => parseOpenArgs(["--browser-use", target], BASE)).toThrow(
        "--browser-use opens http and https URLs only",
      );
    }
    expect(() => parseOpenArgs(["--browser-use=1", "https://a.dev"], BASE)).toThrow(
      "--browser-use takes no value",
    );
    expect(() =>
      parseOpenArgs(["--browser-use", "--split=up", "--replace", "https://a.dev"], BASE),
    ).toThrow("--split and --replace cannot be combined");
  });

  test("--tab needs --browser-use, and --control and --ws are gone", () => {
    expect(() => parseOpenArgs(["--tab", "Docs"], BASE)).toThrow("--tab needs --browser-use");
    for (const args of [["--ws"], ["--browser-use", "--ws"]]) {
      expect(() => parseOpenArgs([...args, "https://a.dev"], BASE)).toThrow("unknown option --ws");
    }
    expect(() => parseOpenArgs(["--control", "https://a.dev"], BASE)).toThrow(
      "unknown option --control",
    );
  });

  test("a terminal starts in --cwd, else in the --worktree directory", () => {
    expect(parseTerminalArgs(["--worktree", "/wt", "--", "ls"], BASE)).toEqual({
      terminal: { cwd: "/wt", command: "ls" },
      worktree: "/wt",
    });
    expect(terminal(["--worktree", "/wt", "--cwd", "/elsewhere"], BASE).cwd).toBe("/elsewhere");
  });
});

describe("planOpens", () => {
  const plan = (
    targets: string[],
    worktrees: { pinnedWorktree?: string; commandWorktree?: string } = {},
    placement?: { split?: "right"; group?: { name: string } },
  ) =>
    planOpens(
      { targets, ...(placement ? { placement } : {}) },
      {
        baseDir: BASE,
        pinnedWorktree: worktrees.pinnedWorktree ?? null,
        commandWorktree: worktrees.pinnedWorktree ?? worktrees.commandWorktree ?? null,
        options: { focus: true },
      },
    );

  test("a single target has no label, and a file alone names no worktree", () => {
    expect(plan(["a.md"])).toEqual([
      { label: "", request: { filePath: "/home/me/repo/a.md", focus: true } },
    ]);
  });

  test("a command's URLs and files share its worktree, leniently for the files", () => {
    expect(plan(["a.md", "https://x.dev"], { commandWorktree: "/wt" })).toEqual([
      {
        label: "a.md: ",
        request: { filePath: "/home/me/repo/a.md", commandWtPath: "/wt", focus: true },
      },
      { label: "https://x.dev: ", request: { url: "https://x.dev", wtPath: "/wt", focus: true } },
    ]);
  });

  test("--worktree pins every target", () => {
    expect(
      plan(["a.md", "https://x.dev"], { pinnedWorktree: "/wt" }).map((o) => o.request),
    ).toEqual([
      { filePath: "/home/me/repo/a.md", pinWtPath: "/wt", focus: true },
      { url: "https://x.dev", wtPath: "/wt", focus: true },
    ]);
  });

  test("a Home terminal's URL goes to the window, with no worktree", () => {
    const planned = planOpens(
      { targets: ["https://x.dev"] },
      {
        baseDir: BASE,
        pinnedWorktree: null,
        commandWorktree: null,
        urlsToWindow: true,
        options: { focus: true, windowId: "w1" },
      },
    );
    expect(planned).toEqual([
      { label: "", request: { url: "https://x.dev", focus: true, windowId: "w1" } },
    ]);
  });

  test("--incognito marks the URLs' requests", () => {
    const planned = planOpens(
      { targets: ["https://x.dev"], incognito: true },
      { baseDir: BASE, pinnedWorktree: null, commandWorktree: "/wt", options: { focus: true } },
    );
    expect(planned.map((o) => o.request)).toEqual([
      { url: "https://x.dev", wtPath: "/wt", focus: true, incognito: true },
    ]);
  });

  test("a URL with no worktree has no request, and the files still go", () => {
    const [file, url] = plan(["a.md", "https://x.dev"]);
    expect(file!.request).toEqual({ filePath: "/home/me/repo/a.md", focus: true });
    expect(url).toEqual({ label: "https://x.dev: " });
  });

  test("several targets with --split share one batch; other placements need none", () => {
    const placements = plan(["a.md", "b.md"], {}, { split: "right" }).map(
      (open) => open.request?.placement,
    );
    expect(placements[0]?.batch).toBeString();
    expect(placements[1]).toEqual(placements[0]);

    expect(plan(["a.md"], {}, { split: "right" })[0]!.request?.placement).toEqual({
      split: "right",
    });
    expect(plan(["a.md", "b.md"], {}, { group: { name: "x" } })[0]!.request?.placement).toEqual({
      group: { name: "x" },
    });
  });
});

describe("parseBrowserUseArgs", () => {
  const ADDRESS = { port: 51_234, secret: "cccccccccccccccccccccccc" };
  const ID = formatPageId(ADDRESS);
  const PAGE = { id: ID, ...ADDRESS };

  test("no arguments, help or --help asks for the usage", () => {
    expect(parseBrowserUseArgs([], BASE)).toEqual({ help: true });
    expect(parseBrowserUseArgs(["help"], BASE)).toEqual({ help: true });
    expect(parseBrowserUseArgs(["--help"], BASE)).toEqual({ help: true });
    expect(parseBrowserUseArgs(["-h", ID, "snapshot"], BASE)).toEqual({ help: true });
  });

  test("the usage lists every command with its arguments and help", () => {
    for (const [name, { args, help }] of Object.entries(BROWSER_USE_COMMANDS)) {
      expect(BROWSER_USE_USAGE).toContain(args ? `${name} ${args}` : name);
      expect(BROWSER_USE_USAGE).toContain(help);
    }
    expect(BROWSER_USE_USAGE).toContain("loxel --browser-use");
    expect(BROWSER_USE_USAGE).toContain("loxel browser-use <page> <command> [args...]");
  });

  test("the page id comes first and must be one", () => {
    // Not one: a command, no address, a port out of range, a secret too short.
    for (const id of ["snapshot", "lxp_", "lxp_2n9c_abcdefghijklmnop", "lxp_ji2_short"]) {
      expect(() => parseBrowserUseArgs([id, "snapshot"], BASE)).toThrow(
        `not a page id: ${id} (\`loxel --browser-use <url>\` prints one)\nusage: loxel --browser-use`,
      );
    }
    expect(() => parseBrowserUseArgs([ID], BASE)).toThrow("missing browser-use command");
  });

  test("an unknown command fails with the usage", () => {
    expect(() => parseBrowserUseArgs([ID, "scroll"], BASE)).toThrow(
      "unknown browser-use command scroll\nusage: loxel --browser-use",
    );
    expect(() => parseBrowserUseArgs([ID, "tabs"], BASE)).toThrow(
      "unknown browser-use command tabs",
    );
    expect(() => parseBrowserUseArgs(["--bogus", ID, "snapshot"], BASE)).toThrow(
      "unknown option --bogus",
    );
    expect(() => parseBrowserUseArgs(["--endpoint", "x", ID, "snapshot"], BASE)).toThrow(
      "unknown option --endpoint",
    );
  });

  test("a command's arguments are passed as they are", () => {
    expect(parseBrowserUseArgs([ID, "snapshot"], BASE)).toEqual({
      page: PAGE,
      request: { command: "snapshot", args: [] },
    });
    expect(parseBrowserUseArgs([ID, "fill", "e3", "--not-a-flag", "-1"], BASE)).toEqual({
      page: PAGE,
      request: { command: "fill", args: ["e3", "--not-a-flag", "-1"] },
    });
    expect(parseBrowserUseArgs([ID, "select", "e4", "a", "b"], BASE)).toEqual({
      page: PAGE,
      request: { command: "select", args: ["e4", "a", "b"] },
    });
    expect(parseBrowserUseArgs([ID, "new-tab", "https://x.dev"], BASE)).toEqual({
      page: PAGE,
      request: { command: "new-tab", args: ["https://x.dev"] },
    });
    // `--full` is screenshot's only, and `--ws` endpoint's.
    expect(parseBrowserUseArgs([ID, "type", "--full", "--ws"], BASE)).toEqual({
      page: PAGE,
      request: { command: "type", args: ["--full", "--ws"] },
    });
  });

  test("endpoint takes --ws, until --", () => {
    expect(parseBrowserUseArgs([ID, "endpoint"], BASE)).toEqual({
      page: PAGE,
      request: { command: "endpoint", args: [] },
    });
    expect(parseBrowserUseArgs([ID, "endpoint", "--ws"], BASE)).toEqual({
      page: PAGE,
      request: { command: "endpoint", args: [], ws: true },
    });
    expect(parseBrowserUseArgs([ID, "endpoint", "--", "--ws"], BASE)).toEqual({
      page: PAGE,
      request: { command: "endpoint", args: ["--ws"] },
    });
  });

  test("screenshot keeps its file to itself, resolved, and takes --full", () => {
    expect(parseBrowserUseArgs([ID, "screenshot"], BASE)).toEqual({
      page: PAGE,
      request: { command: "screenshot", args: [] },
    });
    expect(parseBrowserUseArgs([ID, "screenshot", "--full", "shots/a.png"], BASE)).toEqual({
      page: PAGE,
      request: { command: "screenshot", args: [], full: true },
      file: "/home/me/repo/shots/a.png",
    });
    expect(parseBrowserUseArgs([ID, "screenshot", "--", "--full"], BASE)).toEqual({
      page: PAGE,
      request: { command: "screenshot", args: [] },
      file: "/home/me/repo/--full",
    });
    expect(() => parseBrowserUseArgs([ID, "screenshot", "a.png", "b.png"], BASE)).toThrow(
      "screenshot takes one file, got 2",
    );
  });
});

describe("parseTabsArgs", () => {
  test("lists the caller's worktree, or --worktree's, resolved", () => {
    expect(parseTabsArgs(["--json"], BASE)).toEqual({});
    expect(parseTabsArgs(["--worktree", "../other", "--json"], BASE)).toEqual({
      worktree: "/home/me/other",
    });
  });

  test("needs --json and takes nothing else", () => {
    expect(() => parseTabsArgs([], BASE)).toThrow("tabs needs --json");
    expect(() => parseTabsArgs(["--json", "src"], BASE)).toThrow("tabs takes no argument src");
    expect(() => parseTabsArgs(["--json", "--focus"], BASE)).toThrow("unknown option --focus");
    expect(() => parseTabsArgs(["--json", "--worktree="], BASE)).toThrow("--worktree needs a path");
  });
});

describe("commands on open tabs", () => {
  const command = (...args: string[]) => parseTabsArgs(args, BASE).command;
  const groupCommand = (...args: string[]) => parseGroupArgs(args, BASE).command;

  test("move takes one place to go", () => {
    expect(command("move", "t1", "--group", "g1")).toEqual({
      action: "move",
      tab: "t1",
      target: { group: "g1" },
    });
    expect(command("move", "--first", "--group=g1", "t1")).toMatchObject({
      target: { group: "g1", first: true },
    });
    expect(command("move", "t1", "--before", "t2")).toMatchObject({ target: { before: "t2" } });
    expect(command("move", "t1", "--after", "t2")).toMatchObject({ target: { after: "t2" } });

    expect(() => command("move", "t1")).toThrow("move needs --group, --before or --after");
    expect(() => command("move", "--group", "g1")).toThrow("move needs a tab");
    expect(() => command("move", "t1", "t2", "--group", "g1")).toThrow("move takes one tab, got 2");
    expect(() => command("move", "t1", "--group", "g1", "--after", "t2")).toThrow("only one of");
    expect(() => command("move", "t1", "--after", "t2", "--first")).toThrow(
      "--first needs --group",
    );
    expect(() => command("move", "t1", "--group", "")).toThrow("--group needs an id");
  });

  test("focus takes one tab, and close takes several", () => {
    expect(command("focus", "t1")).toEqual({ action: "focus", tab: "t1" });
    expect(() => command("focus")).toThrow("focus needs a tab");
    expect(command("close", "t1", "editor-/a b.md")).toEqual({
      action: "close",
      tabs: ["t1", "editor-/a b.md"],
      force: false,
    });
    expect(command("close", "t1", "--force")).toMatchObject({ force: true });
    expect(() => command("close", "--force")).toThrow("close needs a tab");
    // An unset variable in a script.
    expect(() => command("close", "t1", "")).toThrow("an id cannot be empty");
  });

  test("group merges, maximizes and restores", () => {
    expect(groupCommand("merge", "g1", "--into", "g2")).toEqual({
      action: "merge-groups",
      group: "g1",
      into: "g2",
    });
    expect(() => groupCommand("merge", "g1")).toThrow("merge needs --into <group>");
    expect(groupCommand("maximize", "g1")).toEqual({ action: "maximize", target: "g1" });
    expect(groupCommand("restore")).toEqual({ action: "restore" });
    expect(() => groupCommand("restore", "g1")).toThrow("restore takes no argument g1");
    expect(() => groupCommand()).toThrow("missing group command");
    expect(() => groupCommand("minimize")).toThrow("unknown group command minimize");
  });

  test("each takes --worktree", () => {
    expect(parseTabsArgs(["focus", "t1", "--worktree", "../other"], BASE).worktree).toBe(
      "/home/me/other",
    );
    expect(parseGroupArgs(["restore", "--worktree", "/x"], BASE).worktree).toBe("/x");
  });
});
