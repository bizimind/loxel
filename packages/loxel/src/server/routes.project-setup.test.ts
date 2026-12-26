import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { RouteContext } from "./routes";
import { handleRequest, writeInitHook } from "./routes";

let root: string | undefined;

afterEach(async () => {
  if (root) await rm(root, { recursive: true, force: true });
  root = undefined;
});

describe("generated init.wt.sh", () => {
  test("copies quoted nested paths and runs setup commands in the worktree, outside any venv", async () => {
    root = await mkdtemp(join(tmpdir(), "loxel-project-setup-"));
    const worktree = join(root, "worktree");
    const file = "config/user's settings.env";
    await mkdir(join(root, ".wt-local-res", "config"), { recursive: true });
    await mkdir(worktree);
    await writeFile(join(root, ".wt-local-res", file), "TOKEN=value\n");

    await writeInitHook(
      root,
      [file],
      ["printf 'ready\\n' > setup.txt", 'printf "%s %s" "${VIRTUAL_ENV-none}" "$PATH" > venv.txt'],
    );
    await chmod(join(root, "init.wt.sh"), 0o755);
    const proc = Bun.spawn(["bash", join(root, "init.wt.sh")], {
      cwd: worktree,
      // As when `wt add` runs from a terminal with another checkout's venv active.
      env: {
        ...process.env,
        WT_ROOT: root,
        VIRTUAL_ENV: join(root, ".venv"),
        PATH: `${join(root, ".venv", "bin")}:/usr/bin:/bin`,
      },
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(await proc.exited).toBe(0);
    expect(await Bun.file(join(worktree, file)).text()).toBe("TOKEN=value\n");
    expect(await Bun.file(join(worktree, "setup.txt")).text()).toBe("ready\n");
    expect(await Bun.file(join(worktree, "venv.txt")).text()).toBe("none /usr/bin:/bin");
  });

  test("rejects paths that escape the local resource directory", async () => {
    root = await mkdtemp(join(tmpdir(), "loxel-project-setup-"));
    await expect(writeInitHook(root, ["../secret"], [])).rejects.toThrow("without traversal");
    expect(await Bun.file(join(root, "init.wt.sh")).exists()).toBe(false);
  });
});

describe("project conversion preflight", () => {
  async function seedRepo(): Promise<string> {
    root = await mkdtemp(join(tmpdir(), "loxel-project-convert-"));
    await runGit(root, "init", "--initial-branch=main", ".");
    await runGit(root, "config", "user.email", "test@example.com");
    await runGit(root, "config", "user.name", "Test");
    await writeFile(join(root, "README.md"), "test\n");
    await runGit(root, "add", ".");
    await runGit(root, "commit", "-m", "initial");
    return root;
  }

  function context(
    onTeardown: () => void,
    onInitialize: RouteContext["initializeProject"] = async () => ({
      project: {} as never,
      worktrees: [],
    }),
  ): RouteContext {
    return {
      broadcastToSubscribers: () => {},
      broadcastToProject: () => {},
      broadcastAll: () => {},
      sendToActiveWindow: () => false,
      windowWithTabs: () => null,
      sendToWorktreeWindows: () => false,
      externalFolderConflict: () => null,
      getProject: () => undefined,
      findProjectForPath: () => undefined,
      getWorktreeResources: () => undefined,
      suspendWorktreeWatchers: async () => async () => {},
      completeWorktreeRemoval: () => {},
      resolveFilePath: () => null,
      initializeProject: onInitialize,
      teardownProject: onTeardown,
      isShuttingDown: () => false,
      resolveSchema: async () => ({}),
      schemaConsent: {} as never,
      ensureSchemas: async () => {},
      updateYamlSchemas: () => {},
      updateTomlSchemas: () => {},
      formatContent: async () => ({ content: null }),
      getDetectedFormatters: () => [],
      activeWindow: () => null,
      homeDrafts: {} as never,
      startTerminal: async () => {},
      listTerminals: async () => ({ terminals: [] }),
      notifications: () => [],
      askWindowTabs: async () => null,
      runTabsCommand: async () => null,
      queueForWindow: () => "full",
      dropQueuedTerminal: () => {},
      agentTerminals: {} as never,
      agentTerminalPolicy: () => "run",
      setTerminalFrozen: undefined as never,
      resourceMonitor: undefined as never,
      browserControl: {} as never,
    };
  }

  test("rejects detached HEAD without tearing down the live project", async () => {
    const repo = await seedRepo();
    await runGit(repo, "checkout", "--detach");
    let teardownCount = 0;

    const response = await handleRequest(
      new Request("http://localhost/api/projects/convert", {
        method: "POST",
        body: JSON.stringify({ path: repo, copyFiles: [], setupCommands: [] }),
      }),
      context(() => teardownCount++),
    );

    expect(response.status).toBe(400);
    expect(teardownCount).toBe(0);
    expect(existsSync(join(repo, ".git"))).toBe(true);
  });

  test("rejects existing linked worktrees without tearing down the live project", async () => {
    const repo = await seedRepo();
    await writeFile(join(repo, ".git", "info", "exclude"), "linked/\n");
    await runGit(repo, "worktree", "add", "-b", "linked", join(repo, "linked"));
    let teardownCount = 0;

    const response = await handleRequest(
      new Request("http://localhost/api/projects/convert", {
        method: "POST",
        body: JSON.stringify({ path: repo, copyFiles: [], setupCommands: [] }),
      }),
      context(() => teardownCount++),
    );

    expect(response.status).toBe(400);
    expect(teardownCount).toBe(0);
    expect(existsSync(join(repo, ".git"))).toBe(true);
  });

  test("rejects invalid copy paths before tearing down or converting the repository", async () => {
    const repo = await seedRepo();
    let teardownCount = 0;

    const response = await handleRequest(
      new Request("http://localhost/api/projects/convert", {
        method: "POST",
        body: JSON.stringify({ path: repo, copyFiles: ["../secret"], setupCommands: [] }),
      }),
      context(() => teardownCount++),
    );

    expect(response.status).toBe(400);
    expect(teardownCount).toBe(0);
    expect(existsSync(join(repo, ".git"))).toBe(true);
  });

  test("rejects an existing destination before tearing down the live project", async () => {
    const repo = await seedRepo();
    await writeFile(join(repo, ".gitignore"), ".worktrees/\n");
    await runGit(repo, "add", ".gitignore");
    await runGit(repo, "commit", "-m", "ignore worktrees");
    await mkdir(join(repo, ".worktrees", "main"), { recursive: true });
    await writeFile(join(repo, ".worktrees", "main", "local-secret"), "keep me");
    let teardownCount = 0;

    const response = await handleRequest(
      new Request("http://localhost/api/projects/convert", {
        method: "POST",
        body: JSON.stringify({ path: repo, copyFiles: [], setupCommands: [] }),
      }),
      context(() => teardownCount++),
    );

    expect(response.status).toBe(400);
    expect(teardownCount).toBe(0);
    expect(existsSync(join(repo, ".git"))).toBe(true);
    expect(await Bun.file(join(repo, ".worktrees", "main", "local-secret")).text()).toBe("keep me");
  });

  test("restores the live project when conversion fails after teardown", async () => {
    const repo = await seedRepo();
    await writeFile(join(repo, ".gitignore"), ".worktrees/\n");
    await runGit(repo, "add", ".gitignore");
    await runGit(repo, "commit", "-m", "ignore worktrees");
    let initializeCount = 0;

    const response = await handleRequest(
      new Request("http://localhost/api/projects/convert", {
        method: "POST",
        body: JSON.stringify({ path: repo, copyFiles: [], setupCommands: [] }),
      }),
      context(
        () => mkdirSync(join(repo, ".worktrees", "main"), { recursive: true }),
        async () => {
          initializeCount++;
          return { project: {} as never, worktrees: [] };
        },
      ),
    );

    expect(response.status).toBe(500);
    expect(initializeCount).toBe(1);
    expect(existsSync(join(repo, ".git"))).toBe(true);
  });
});

async function runGit(cwd: string, ...args: string[]): Promise<void> {
  const proc = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  const [exitCode, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${stderr}`);
}
