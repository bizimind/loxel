import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { $ } from "bun";

import type { PluginDataRequest } from "@/api/plugin-data-model";
import { writeExecutable } from "@/test/executable";

import { type PluginDataContext, handlePluginDataRequest } from "./plugin-data-routes";

let base: string;
let root: string;
let tools: string;

beforeAll(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), "loxel-plugin-data-")));
  root = path.join(base, "shop");
  tools = path.join(base, "tools");
  await mkdir(tools);
  await $`git init -q -b main ${root}`;
  await Bun.write(path.join(root, "src/app.ts"), "export const a = 1;\n");
  await $`git -C ${root} add . && git -C ${root} -c user.name=Dana -c user.email=dana@example.com commit -q -m "First"`;
  await Bun.write(path.join(root, "new.txt"), "new");
  await Bun.write(path.join(root, "binary"), "a\0b");
  await Bun.write(path.join(root, ".worktrees/other/secret.txt"), "another worktree's");
  await Bun.write(path.join(base, "outside.txt"), "outside");
  await symlink(path.join(base, "outside.txt"), path.join(root, "link.txt"));
  await symlink(base, path.join(root, "link-folder"));
  await symlink(path.join(root, ".git"), path.join(root, "git-link"));
  await symlink("src/app.ts", path.join(root, "inside-link.ts"));
  await writeExecutable(path.join(tools, "gh"), `#!/bin/sh\nprintf '%s|' "$PWD" "$@"\n`);
});
afterAll(() => rm(base, { recursive: true, force: true }));

function ask(request: PluginDataRequest, changes: Partial<PluginDataContext> = {}) {
  return handlePluginDataRequest(
    new Request("http://x/api/plugin-data", { method: "POST", body: JSON.stringify(request) }),
    {
      findProjectForPath: (wt) =>
        wt === root ? { cwd: root, worktreesDir: path.join(root, ".worktrees") } : undefined,
      listProjects: async () => [{ name: "shop", path: root }],
      spawnEnv: () => ({ PATH: `${tools}:${process.env.PATH}` }),
      ...changes,
    },
  );
}
const value = async (response: Promise<Response>) => (await (await response).json()).value;
const failure = async (response: Promise<Response>) => (await (await response).json()).error;
const readFile = (file: string) => ask({ type: "read-file", worktree: root, path: file });

test("lists worktrees without their paths", async () => {
  expect(await value(ask({ type: "worktrees" }))).toEqual([
    { name: "shop", branch: "main", project: "shop" },
  ]);
});

test("reads the status and the history, without email addresses", async () => {
  const status = await value(ask({ type: "git-status", worktree: root }));
  expect(status).toMatchObject({ branch: "main", staged: [], unstaged: [] });
  expect(status.untracked).toContain("new.txt");

  const log = await value(ask({ type: "git-log", worktree: root, limit: 5 }));
  expect(log).toMatchObject([{ message: "First", author: "Dana" }]);
  expect(JSON.stringify(log)).not.toContain("dana@example.com");
});

test("refuses a worktree Loxel doesn't have open", async () => {
  expect(await failure(ask({ type: "git-status", worktree: base }))).toContain("not open");
});

describe("files", () => {
  test("reads a file, also through a link that stays inside", async () => {
    expect(await value(readFile("src/app.ts"))).toBe("export const a = 1;\n");
    expect(await value(readFile("inside-link.ts"))).toBe("export const a = 1;\n");
  });

  test.each([
    ["above the worktree", "../outside.txt"],
    ["by absolute path", "/etc/hosts"],
    ["through a link to a file outside", "link.txt"],
    ["through a link to a folder outside", "link-folder/outside.txt"],
    ["Git's own", ".git/config"],
    ["Git's own, by another case", ".GIT/config"],
    ["Git's own, through a link", "git-link/config"],
    ["of another worktree inside this one", ".worktrees/other/secret.txt"],
    ["that isn't there", "missing.txt"],
  ])("refuses a file %s", async (_case, file) => {
    expect(await failure(readFile(file))).toBe("No such file in the worktree");
  });

  test("refuses a folder, and a file that isn't text", async () => {
    expect(await failure(readFile("src"))).toBe("Not a file");
    expect(await failure(readFile("binary"))).toBe("Not a text file");
  });

  test("lists a folder without Git's, and none outside", async () => {
    const names = await value(ask({ type: "list-files", worktree: root, path: "." }));
    expect(names).toContainEqual({ name: "src", type: "folder" });
    expect(names).toContainEqual({ name: "link.txt", type: "link" });
    expect(names.map((entry: { name: string }) => entry.name)).not.toContain(".git");
    for (const outside of ["..", "link-folder", ".worktrees/other"]) {
      const response = ask({ type: "list-files", worktree: root, path: outside });
      expect(await failure(response)).toBe("No such file in the worktree");
    }
  });
});

/** A process id as `echo` prints it. Never 0, which would signal the test run itself. */
const PID_LINE = /^[1-9]\d*\n$/;

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("programs", () => {
  const run = (
    args: string[],
    env?: PluginDataContext["spawnEnv"],
    changes: Partial<PluginDataContext> = {},
  ) =>
    ask(
      { type: "run-program", worktree: root, program: "gh", args },
      { ...(env === undefined ? {} : { spawnEnv: env }), ...changes },
    );

  test("runs in the worktree, each argument as it is", async () => {
    const result = await value(run(["pr", "a b", "$(touch x); `id`"]));
    expect(result).toEqual({
      exitCode: 0,
      stdout: `${root}|pr|a b|$(touch x); \`id\`|`,
      stderr: "",
    });
  });

  test("gives back the output of a program that fails", async () => {
    const failing = path.join(base, "failing");
    await writeExecutable(
      path.join(failing, "gh"),
      "#!/bin/sh\necho 'not signed in' >&2\nexit 4\n",
    );
    expect(await value(run([], () => ({ PATH: `${failing}:/bin` })))).toEqual({
      exitCode: 4,
      stdout: "",
      stderr: "not signed in\n",
    });
  });

  test("ends a program that prints too much, with what it started", async () => {
    const endless = path.join(base, "endless");
    const pidFile = path.join(endless, "pid");
    await writeExecutable(
      path.join(endless, "gh"),
      `#!/bin/sh\nsleep 600 &\necho $! > ${pidFile}\nexec /usr/bin/yes\n`,
    );
    const response = run([], () => ({ PATH: `${endless}:/bin` }));
    expect(await failure(response)).toContain("printed over 5 MB");
    const started = await Bun.file(pidFile).text();
    expect(started).toMatch(PID_LINE);
    // Killed, and gone once the system has collected it.
    while (isRunning(Number(started))) await Bun.sleep(10);
  });

  test("ends a program that runs for too long", async () => {
    const slow = path.join(base, "slow");
    await writeExecutable(path.join(slow, "gh"), "#!/bin/sh\nexec sleep 600\n");
    const response = run([], () => ({ PATH: `${slow}:/bin` }), { programTimeoutMs: 1 });
    expect(await failure(response)).toContain("ran for too long");
  });

  test("gives back the output of a program that leaves another holding it open", async () => {
    const leaving = path.join(base, "leaving");
    await writeExecutable(path.join(leaving, "gh"), "#!/bin/sh\nsleep 600 &\necho $!\nexit 0\n");
    const result = await value(run([], () => ({ PATH: `${leaving}:/bin` })));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(PID_LINE);
    process.kill(Number(result.stdout), "SIGKILL");
  });

  test("never runs a program the repository ships", async () => {
    await writeExecutable(path.join(root, "bin/gh"), "#!/bin/sh\necho repository\n");
    const shipped = () => ({ PATH: `${path.join(root, "bin")}:./bin:/nonexistent` });
    expect(await failure(run([], shipped))).toContain("is not installed");
    const linked = path.join(base, "linked");
    await mkdir(linked);
    await symlink(path.join(root, "bin/gh"), path.join(linked, "gh"));
    expect(await failure(run([], () => ({ PATH: linked })))).toContain("is not installed");
  });
});
