import { describe, expect, test } from "bun:test";

import {
  PermissionsSchema,
  covers,
  describePermissions,
  permissionWarnings,
  stillAsked,
} from "./permissions";

const parse = (value: unknown) => PermissionsSchema.parse(value);

describe("programs", () => {
  test.each(["gh", "node", "python3.12", "g++"])("accepts %s", (program) => {
    expect(parse({ programs: [program] }).programs).toEqual([program]);
  });

  test.each(["/tmp/gh", "./gh", "../gh", "gh pr list", "-gh", "", "gh\n"])(
    "refuses %p",
    (program) => {
      expect(PermissionsSchema.safeParse({ programs: [program] }).success).toBe(false);
    },
  );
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
  const approved = parse({ read: ["git"], hosts: ["a.example.com"], programs: ["gh"] });

  test("the same and less", () => {
    expect(covers(approved, approved)).toBe(true);
    expect(covers(approved, parse({ read: ["git"] }))).toBe(true);
    expect(covers(approved, parse({}))).toBe(true);
  });

  test.each([
    ["one more thing to read", { read: ["git", "files"] }],
    ["another host", { hosts: ["b.example.com"] }],
    ["an approved host as a link", { links: ["a.example.com"] }],
    ["another program", { programs: ["gh", "git"] }],
  ])("not %s", (_case, asked) => {
    expect(covers(approved, parse(asked))).toBe(false);
  });

  test("what a plugin stops asking for is no longer approved", () => {
    expect(stillAsked(approved, parse({ read: ["git"] }))).toEqual(parse({ read: ["git"] }));
  });
});

describe("the approval question", () => {
  test("marks what is new", () => {
    const asked = parse({ read: ["git"], programs: ["gh"] });
    expect(describePermissions(asked, parse({ read: ["git"] }))).toEqual([
      { text: "Read the Git status and history of the worktree it is shown for", isNew: false },
      { text: "Run gh on your computer, outside the plugin's sandbox", isNew: true },
    ]);
  });

  test("a plugin that runs programs gets one warning, which covers the others", () => {
    const asked = parse({ read: ["files"], hosts: ["a.example.com"], programs: ["gh", "git"] });
    const warnings = permissionWarnings(asked);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toStartWith("With gh and git, this plugin can do anything you can");
  });

  test("warns when a plugin can both read and send", () => {
    expect(permissionWarnings(parse({ read: ["files"], hosts: ["a.example.com"] }))).toEqual([
      "It can read your files and send them to a.example.com.",
    ]);
    expect(permissionWarnings(parse({ read: ["files"] }))).toEqual([]);
    expect(permissionWarnings(parse({ hosts: ["a.example.com"] }))).toEqual([]);
  });
});
