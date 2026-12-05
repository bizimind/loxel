import { describe, expect, test } from "bun:test";

import { BROWSER_USE_COMMANDS } from "./api/browser-use-model";
import {
  BROWSER_USAGE,
  type BrowserArgs,
  parseBrowserArgs,
  parseOpenArgs,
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

  test("--control asks for a page to open, with the open flags of a plain URL", () => {
    expect(parseOpenArgs(["--control", "https://x.dev"], BASE)).toEqual({
      control: { url: "https://x.dev" },
    });
    expect(
      parseOpenArgs(
        ["https://x.dev", "--control", "--split=right", "--no-focus", "--incognito", "--ws"],
        BASE,
      ),
    ).toEqual({
      control: { url: "https://x.dev" },
      placement: { split: "right" },
      focus: false,
      incognito: true,
      ws: true,
    });
    expect(
      parseOpenArgs(["--control", "--worktree=/wt", "--", "http://localhost:3000"], BASE),
    ).toEqual({ control: { url: "http://localhost:3000" }, worktree: "/wt" });
  });

  test("--control --tab asks for an open tab, which takes no layout flags", () => {
    expect(
      parseOpenArgs(["--control", "--tab", "Docs", "--worktree", "/wt", "--focus"], BASE),
    ).toEqual({ control: { tab: "Docs" }, worktree: "/wt", focus: true });
    expect(parseOpenArgs(["--control", "--tab=https://x.dev/a", "--ws"], BASE)).toEqual({
      control: { tab: "https://x.dev/a" },
      ws: true,
    });
    for (const flag of ["--split=up", "--replace", "--group=a", "--incognito"]) {
      expect(() => parseOpenArgs(["--control", "--tab", "Docs", flag], BASE)).toThrow(
        "--tab names an open tab",
      );
    }
    expect(() => parseOpenArgs(["--control", "--tab="], BASE)).toThrow("--tab needs a tab title");
  });

  test("--control takes exactly one URL, or --tab, and no files or folders", () => {
    expect(() => parseOpenArgs(["--control"], BASE)).toThrow(
      "--control needs a URL or --tab <tab>\nusage: loxel",
    );
    expect(() => parseOpenArgs(["--control", "https://a.dev", "https://b.dev"], BASE)).toThrow(
      "--control takes one URL, got 2",
    );
    expect(() => parseOpenArgs(["--control", "--tab", "Docs", "https://a.dev"], BASE)).toThrow(
      "--control takes a URL or --tab, not both",
    );
    for (const target of ["a.md", ".", "file:///etc/hosts"]) {
      expect(() => parseOpenArgs(["--control", target], BASE)).toThrow(
        "--control opens http and https URLs only",
      );
    }
    expect(() => parseOpenArgs(["--control=1", "https://a.dev"], BASE)).toThrow(
      "--control takes no value",
    );
    expect(() =>
      parseOpenArgs(["--control", "--split=up", "--replace", "https://a.dev"], BASE),
    ).toThrow("--split and --replace cannot be combined");
  });

  test("--tab and --ws need --control", () => {
    expect(() => parseOpenArgs(["--tab", "Docs"], BASE)).toThrow("--tab and --ws need --control");
    expect(() => parseOpenArgs(["--ws", "https://a.dev"], BASE)).toThrow(
      "--tab and --ws need --control",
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

describe("parseBrowserArgs", () => {
  const ENDPOINT = "http://127.0.0.1:9222/token/";

  test("no command, help or --help asks for the usage", () => {
    expect(parseBrowserArgs([], BASE)).toEqual({ help: true });
    expect(parseBrowserArgs(["help"], BASE)).toEqual({ help: true });
    expect(parseBrowserArgs(["--help"], BASE)).toEqual({ help: true });
    expect(parseBrowserArgs(["-h", "snapshot"], BASE)).toEqual({ help: true });
  });

  test("the usage lists every command with its arguments and help", () => {
    for (const [name, { args, help }] of Object.entries(BROWSER_USE_COMMANDS)) {
      expect(BROWSER_USAGE).toContain(args ? `${name} ${args}` : name);
      expect(BROWSER_USAGE).toContain(help);
    }
    expect(BROWSER_USAGE).toContain("loxel browser open");
  });

  test("an unknown command fails with the usage", () => {
    expect(() => parseBrowserArgs(["scroll"], BASE)).toThrow(
      "unknown browser command scroll\nusage: loxel browser open",
    );
    expect(() => parseBrowserArgs(["--bogus", "snapshot"], BASE)).toThrow("unknown option --bogus");
  });

  test("open takes the arguments of --control, without --ws", () => {
    expect(parseBrowserArgs(["open", "--split", "right", "https://x.dev"], BASE)).toEqual({
      open: { control: { url: "https://x.dev" }, placement: { split: "right" } },
    });
    expect(parseBrowserArgs(["open", "--incognito", "--no-focus", "https://x.dev"], BASE)).toEqual({
      open: { control: { url: "https://x.dev" }, incognito: true, focus: false },
    });
    expect(parseBrowserArgs(["open", "--tab", "Docs", "--worktree", "/wt"], BASE)).toEqual({
      open: { control: { tab: "Docs" }, worktree: "/wt" },
    });
    expect(() => parseBrowserArgs(["open"], BASE)).toThrow("open needs a URL or --tab <tab>");
    expect(() => parseBrowserArgs(["open", "a.md"], BASE)).toThrow(
      "open opens http and https URLs only",
    );
    expect(() => parseBrowserArgs(["open", "--tab", "Docs", "--replace"], BASE)).toThrow(
      "--tab names an open tab",
    );
    expect(() => parseBrowserArgs(["open", "--ws", "https://x.dev"], BASE)).toThrow(
      "unknown option --ws",
    );
    expect(() => parseBrowserArgs(["--endpoint", ENDPOINT, "open", "https://x.dev"], BASE)).toThrow(
      "--endpoint does not apply to open",
    );
  });

  test("a command's arguments are passed as they are", () => {
    expect(parseBrowserArgs(["snapshot"], BASE)).toEqual({
      request: { command: "snapshot", args: [] },
    });
    expect(parseBrowserArgs(["fill", "e3", "--not-a-flag", "-1"], BASE)).toEqual({
      request: { command: "fill", args: ["e3", "--not-a-flag", "-1"] },
    });
    expect(parseBrowserArgs(["select", "e4", "a", "b"], BASE)).toEqual({
      request: { command: "select", args: ["e4", "a", "b"] },
    });
    // `--full` is screenshot's only.
    expect(parseBrowserArgs(["type", "--full"], BASE)).toEqual({
      request: { command: "type", args: ["--full"] },
    });
  });

  test("--endpoint goes before or after the command, until --", () => {
    const sent: BrowserArgs = { request: { command: "click", args: ["e1"] }, endpoint: ENDPOINT };
    expect(parseBrowserArgs(["--endpoint", ENDPOINT, "click", "e1"], BASE)).toEqual(sent);
    expect(parseBrowserArgs([`--endpoint=${ENDPOINT}`, "click", "e1"], BASE)).toEqual(sent);
    expect(parseBrowserArgs(["click", "e1", "--endpoint", ENDPOINT], BASE)).toEqual(sent);
    expect(parseBrowserArgs(["click", `--endpoint=${ENDPOINT}`, "e1"], BASE)).toEqual(sent);
    expect(parseBrowserArgs(["type", "--", "--endpoint", "x"], BASE)).toEqual({
      request: { command: "type", args: ["--endpoint", "x"] },
    });
    expect(() => parseBrowserArgs(["click", "e1", "--endpoint"], BASE)).toThrow(
      "--endpoint needs a value",
    );
    for (const endpoint of ["ws://127.0.0.1:9222/token/devtools/browser/b", "token"]) {
      expect(() => parseBrowserArgs(["--endpoint", endpoint, "snapshot"], BASE)).toThrow(
        "--endpoint takes the http:// endpoint",
      );
    }
  });

  test("screenshot keeps its file to itself, resolved, and takes --full", () => {
    expect(parseBrowserArgs(["screenshot"], BASE)).toEqual({
      request: { command: "screenshot", args: [] },
    });
    expect(parseBrowserArgs(["screenshot", "--full", "shots/a.png"], BASE)).toEqual({
      request: { command: "screenshot", args: [], full: true },
      file: "/home/me/repo/shots/a.png",
    });
    expect(parseBrowserArgs(["screenshot", "--", "--full"], BASE)).toEqual({
      request: { command: "screenshot", args: [] },
      file: "/home/me/repo/--full",
    });
    expect(() => parseBrowserArgs(["screenshot", "a.png", "b.png"], BASE)).toThrow(
      "screenshot takes one file, got 2",
    );
  });
});
