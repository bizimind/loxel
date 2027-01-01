import { describe, expect, test } from "bun:test";

import { commandProblem, fillCommand } from "./commands";
import {
  PermissionsSchema,
  covers,
  describePermissions,
  permissionWarnings,
  stillAsked,
} from "./permissions";

const parse = (value: unknown) => PermissionsSchema.parse(value);

describe("commandProblem", () => {
  test.each([
    "gh pr list --json number,title --limit 50 --state open",
    "gh pr view {number} --json title,body",
    "gh pr view --json number",
    "gh issue list --json number",
    "gh issue view {number} --json body",
  ])("accepts %s", (command) => {
    expect(commandProblem(command.split(" "))).toBeNull();
  });

  test.each([
    ["another program", "rm -rf /"],
    ["a shell", "sh -c gh"],
    ["a program by path", "/tmp/gh pr list --json number"],
    ["a command that writes", "gh pr merge {number} --json number"],
    ["the API, which can write", "gh api graphql --json number"],
    ["a command that prints the token", "gh auth token --json x"],
    ["the user's own aliases", "gh co list --json number"],
    ["--jq, which reads the environment", "gh pr list --json number --jq env"],
    ["--jq in one word", "gh pr list --json number --jq=env"],
    ["-q", "gh pr list --json number -q env"],
    ["--template", "gh pr list --json number --template x"],
    ["--web", "gh pr view {number} --web true --json number"],
    ["another repository", "gh pr list --repo other/repo --json number"],
    ["an option as a value", "gh pr list --json --web"],
    ["a number where a list takes none", "gh pr list {number} --json number"],
    ["the placeholder inside an option", "gh pr list --limit {number} --json number"],
    ["two numbers", "gh pr view {number} {number} --json number"],
    ["the same option twice", "gh pr list --json number --json title"],
    ["no --json", "gh pr list --limit 5"],
    ["nothing", ""],
    ["a name from Object's prototype", "constructor"],
  ])("refuses %s", (_case, command) => {
    expect(commandProblem(command.split(" "))).not.toBeNull();
  });
});

describe("fillCommand", () => {
  const view = ["gh", "pr", "view", "{number}", "--json", "title"];

  test("puts the number in its place", () => {
    expect(fillCommand(view, 12)).toEqual(["gh", "pr", "view", "12", "--json", "title"]);
  });

  test.each([undefined, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 1e21])(
    "refuses %p",
    (number) => {
      expect(() => fillCommand(view, number)).toThrow();
    },
  );

  test("refuses a number the command has no place for", () => {
    expect(() => fillCommand(["gh", "pr", "list", "--json", "title"], 1)).toThrow();
  });
});

describe("hosts", () => {
  test.each(["api.github.com", "example.co.uk", "xn--bcher-kva.example"])("accepts %s", (host) => {
    expect(parse({ hosts: [host] }).hosts).toEqual([host]);
  });

  test.each([
    "localhost",
    "127.0.0.1",
    "[::1]",
    "2130706433",
    "router.local",
    "app.localhost",
    "db.internal",
    "*.example.com",
    "example.com:8080",
    "https://example.com",
    "example.com/path",
    "user@example.com",
    "Example.com",
    "example",
    "example.com.",
  ])("refuses %s", (host) => {
    expect(PermissionsSchema.safeParse({ hosts: [host] }).success).toBe(false);
    expect(PermissionsSchema.safeParse({ links: [host] }).success).toBe(false);
  });
});

describe("covers", () => {
  const approved = parse({
    read: ["git"],
    hosts: ["a.example.com"],
    commands: { list: ["gh", "pr", "list", "--json", "number"] },
  });

  test("the same and less", () => {
    expect(covers(approved, approved)).toBe(true);
    expect(covers(approved, parse({ read: ["git"] }))).toBe(true);
    expect(covers(approved, parse({}))).toBe(true);
  });

  test.each([
    ["one more thing to read", { read: ["git", "files"] }],
    ["another host", { hosts: ["b.example.com"] }],
    ["an approved host as a link", { links: ["a.example.com"] }],
    [
      "a command changed under its name",
      { commands: { list: ["gh", "issue", "list", "--json", "body"] } },
    ],
  ])("not %s", (_case, asked) => {
    expect(covers(approved, parse(asked))).toBe(false);
  });

  test("what a plugin stops asking for is no longer approved", () => {
    expect(stillAsked(approved, parse({ read: ["git"] }))).toEqual(parse({ read: ["git"] }));
  });
});

describe("the approval question", () => {
  test("shows a command in full, and marks what is new", () => {
    const asked = parse({
      read: ["git"],
      commands: { view: ["gh", "pr", "view", "{number}", "--json", "title"] },
    });
    expect(describePermissions(asked, parse({ read: ["git"] }))).toEqual([
      { text: "Read the Git status and history of the worktree it is shown for", isNew: false },
      {
        text: "Run this command in the worktree, signed in as you",
        command: "gh pr view {number} --json title",
        isNew: true,
      },
    ]);
  });

  test("warns when a plugin can both read and send", () => {
    expect(permissionWarnings(parse({ read: ["files"], hosts: ["a.example.com"] }))).toEqual([
      "It can read your files and send them to a.example.com.",
    ]);
    expect(permissionWarnings(parse({ read: ["files"] }))).toEqual([]);
    expect(permissionWarnings(parse({ hosts: ["a.example.com"] }))).toEqual([]);
  });
});
