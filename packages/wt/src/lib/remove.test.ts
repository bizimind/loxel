import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readdir, rename, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  branchExists,
  detachWorktree,
  git,
  pathExists,
  TRASH_DIR,
  worktreeStatus,
} from "../git/index.ts";
import {
  createTestRepo,
  enableOriginTracking,
  seedPath,
  writeHook,
  type TestRepo,
} from "../test-repo.ts";
import { executeAdd } from "./add.ts";
import { executeRemove, planRemove } from "./remove.ts";

let repo: TestRepo;

afterEach(() => repo.cleanup());

describe("planRemove", () => {
  test("describes a clean worktree", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "feat/foo", repoPath: repo.root });

    expect(await planRemove({ name: "feat/foo", repoPath: repo.root })).toEqual({
      name: "feat/foo",
      worktreePath: added.path,
      branch: "feat/foo",
      dirty: false,
      isMain: false,
      locked: false,
      hasHook: false,
    });
  });

  test("says when the repository has a clean.wt.sh", async () => {
    repo = await createTestRepo({ bare: true });
    await writeHook(repo.root, "clean.wt.sh", "true");
    await executeAdd({ name: "hooked", repoPath: repo.root });

    expect((await planRemove({ name: "hooked", repoPath: repo.root })).hasHook).toBe(true);
  });

  test("is dirty for a modified file", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "modified", repoPath: repo.root });
    await Bun.write(join(added.path, "README.md"), "# changed\n");

    expect((await planRemove({ name: "modified", repoPath: repo.root })).dirty).toBe(true);
  });

  test("is dirty for an untracked file only", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "untracked", repoPath: repo.root });
    await Bun.write(join(added.path, "scratch.txt"), "note\n");

    expect((await planRemove({ name: "untracked", repoPath: repo.root })).dirty).toBe(true);
  });

  test("does not treat the main checkout as a managed worktree", async () => {
    repo = await createTestRepo();
    const name = repo.root.split("/").pop() ?? "";

    await expect(planRemove({ name, repoPath: repo.root })).rejects.toThrow(
      "No worktrees exist yet",
    );
  });

  test("lists available worktrees when the name is unknown", async () => {
    repo = await createTestRepo({ bare: true });
    await executeAdd({ name: "feat/foo", repoPath: repo.root });

    await expect(planRemove({ name: "nope", repoPath: repo.root })).rejects.toThrow("feat/foo");
  });

  test("requires the full canonical name for a nested worktree", async () => {
    repo = await createTestRepo({ bare: true });
    await executeAdd({ name: "feat/foo", repoPath: repo.root });

    await expect(planRemove({ name: "foo", repoPath: repo.root })).rejects.toThrow("feat/foo");
    expect(await pathExists(join(repo.root, ".worktrees", "feat", "foo"))).toBe(true);
  });
});

describe("executeRemove", () => {
  test("removes a clean worktree and keeps the branch by default", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "feat/foo", repoPath: repo.root });

    const result = await executeRemove({
      name: "feat/foo",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });

    expect(result).toEqual({
      name: "feat/foo",
      path: added.path,
      removed: true,
      branchDeleted: false,
      hookRan: false,
    });
    expect(await Bun.file(join(added.path, "README.md")).exists()).toBe(false);
    expect(await branchExists(repo.root, "feat/foo")).toBe(true);
    // The empty `feat/` directory must go too, or the name cannot be reused.
    expect(await pathExists(join(repo.root, ".worktrees", "feat"))).toBe(false);
    expect(await pathExists(join(repo.root, ".worktrees"))).toBe(true);
  });

  test("deletes the branch when asked", async () => {
    repo = await createTestRepo({ bare: true });
    await executeAdd({ name: "doomed", repoPath: repo.root });

    const result = await executeRemove({
      name: "doomed",
      repoPath: repo.root,
      deleteBranch: true,
      force: true,
    });

    expect(result.branchDeleted).toBe(true);
    expect(await branchExists(repo.root, "doomed")).toBe(false);
  });

  test("refuses a dirty worktree without force", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "dirty", repoPath: repo.root });
    await Bun.write(join(added.path, "scratch.txt"), "note\n");

    await expect(
      executeRemove({ name: "dirty", repoPath: repo.root, deleteBranch: false, force: false }),
    ).rejects.toThrow("uncommitted or untracked changes");
    expect(await Bun.file(join(added.path, "scratch.txt")).exists()).toBe(true);
  });

  test("removes a dirty worktree with force", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "dirty", repoPath: repo.root });
    await Bun.write(join(added.path, "scratch.txt"), "note\n");

    const result = await executeRemove({
      name: "dirty",
      repoPath: repo.root,
      deleteBranch: false,
      force: true,
    });

    expect(result.removed).toBe(true);
    expect(await Bun.file(join(added.path, "scratch.txt")).exists()).toBe(false);
  });

  test("refuses to resolve the main checkout as a managed worktree", async () => {
    repo = await createTestRepo();
    const name = repo.root.split("/").pop() ?? "";

    await expect(
      executeRemove({ name, repoPath: repo.root, deleteBranch: false, force: true }),
    ).rejects.toThrow("No worktrees exist yet");
  });

  test("refuses a locked worktree before running clean.wt.sh", async () => {
    repo = await createTestRepo({ bare: true });
    await writeHook(repo.root, "clean.wt.sh", 'touch "$WT_ROOT/torn-down"');
    const added = await executeAdd({ name: "locked", repoPath: repo.root });
    await git(["worktree", "lock", added.path], repo.root);

    expect((await planRemove({ name: "locked", repoPath: repo.root })).locked).toBe(true);
    await expect(
      executeRemove({ name: "locked", repoPath: repo.root, deleteBranch: false, force: true }),
    ).rejects.toThrow("git worktree unlock");

    expect(await pathExists(join(repo.root, "torn-down"))).toBe(false);
    expect(await pathExists(added.path)).toBe(true);
  });

  test("does not bypass a worktree lock when force is used for dirty files", async () => {
    repo = await createTestRepo();
    const created = await executeAdd({ name: "locked", repoPath: repo.root });
    await Bun.write(join(created.path, "dirty.txt"), "keep me");
    await Bun.$`git -C ${repo.root} worktree lock ${created.path}`.quiet();

    await expect(
      executeRemove({ name: "locked", repoPath: repo.root, deleteBranch: false, force: true }),
    ).rejects.toThrow(/locked/i);
    expect(await Bun.file(join(created.path, "dirty.txt")).text()).toBe("keep me");
  });

  test("runs clean.wt.sh before removal, inside the worktree", async () => {
    repo = await createTestRepo({ bare: true });
    await writeHook(repo.root, "clean.wt.sh", 'echo "$WT_NAME at $PWD" >> "$WT_ROOT/cleaned.txt"');
    const added = await executeAdd({ name: "hooked", repoPath: repo.root });

    const result = await executeRemove({
      name: "hooked",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });

    expect(result.hookRan).toBe(true);
    expect((await Bun.file(join(repo.root, "cleaned.txt")).text()).trim()).toBe(
      `hooked at ${added.path}`,
    );
  });

  test("allowHook false removes without running clean.wt.sh", async () => {
    repo = await createTestRepo({ bare: true });
    await writeHook(repo.root, "clean.wt.sh", 'touch "$WT_ROOT/torn-down"');
    const added = await executeAdd({ name: "held", repoPath: repo.root });
    const asked: string[] = [];

    const result = await executeRemove({
      name: "held",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
      allowHook: (worktreePath) => {
        asked.push(worktreePath);
        return false;
      },
    });

    expect(asked).toEqual([added.path]);
    expect(result).toMatchObject({ removed: true, hookRan: false, hookSkipped: true });
    expect(await pathExists(join(repo.root, "torn-down"))).toBe(false);
  });

  test("a failing clean.wt.sh warns but still removes", async () => {
    repo = await createTestRepo({ bare: true });
    await writeHook(repo.root, "clean.wt.sh", "exit 1");
    const added = await executeAdd({ name: "hooked", repoPath: repo.root });
    const warnings: string[] = [];

    const result = await executeRemove(
      { name: "hooked", repoPath: repo.root, deleteBranch: false, force: false },
      { log: () => {}, warn: (message) => warnings.push(message) },
    );

    expect(result.removed).toBe(true);
    expect(result.hookRan).toBe(false);
    expect(warnings.join("\n")).toContain("clean.wt.sh exited with code 1");
    expect(await Bun.file(join(added.path, "README.md")).exists()).toBe(false);
  });

  test("removes a registered worktree whose checkout disappeared", async () => {
    repo = await createTestRepo({ bare: true });
    await writeHook(repo.root, "clean.wt.sh", "true");
    const added = await executeAdd({ name: "missing", repoPath: repo.root });
    await rm(added.path, { recursive: true });
    const warnings: string[] = [];

    expect((await planRemove({ name: "missing", repoPath: repo.root })).dirty).toBe(false);
    const result = await executeRemove(
      { name: "missing", repoPath: repo.root, deleteBranch: false, force: false },
      { log: () => {}, warn: (message) => warnings.push(message) },
    );

    expect(result.removed).toBe(true);
    expect(result.hookRan).toBe(false);
    expect(warnings.join("\n")).toContain("clean.wt.sh failed to run");
  });

  /** Make the repository's entry for `name` record `path` as its checkout. */
  async function recordPath(name: string, path: string): Promise<void> {
    await Bun.write(join(repo.root, "worktrees", name, "gitdir"), `${path}/.git\n`);
  }

  function forceRemove(name: string): Promise<unknown> {
    return executeRemove({ name, repoPath: repo.root, deleteBranch: false, force: true });
  }

  test.each(["plain folder", "other repository", "worktree of another repository"])(
    "refuses a linked worktrees folder's %s that is not its own worktree",
    async (kind) => {
      repo = await createTestRepo({ bare: true });
      const elsewhere = join(repo.root, "elsewhere");
      const target = join(elsewhere, "foo");
      await executeAdd({ name: "foo", repoPath: repo.root });
      await rm(join(repo.root, ".worktrees"), { recursive: true });
      await mkdir(elsewhere);
      await symlink(elsewhere, join(repo.root, ".worktrees"));
      await recordPath("foo", target);

      const other = join(repo.root, "other");
      if (kind === "plain folder") await mkdir(target);
      if (kind === "other repository") await git(["clone", repo.root, target], repo.root);
      if (kind === "worktree of another repository") {
        await git(["clone", repo.root, other], repo.root);
        await git(["worktree", "add", "-b", "theirs", target], other);
      }
      await Bun.write(join(target, "keep.txt"), "x");

      await expect(forceRemove("foo")).rejects.toThrow("not a worktree of this repository");
      expect(await Bun.file(join(target, "keep.txt")).exists()).toBe(true);
    },
  );

  test("refuses a folder reached through a link and a parent segment", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "foo", repoPath: repo.root });
    const inner = join(repo.root, "elsewhere", "inner");
    const target = join(repo.root, "elsewhere", "foo");
    await mkdir(inner, { recursive: true });
    await Bun.write(join(target, "keep.txt"), "x");
    await symlink(inner, join(repo.root, ".worktrees", "link"));
    await recordPath("foo", `${join(repo.root, ".worktrees")}/link/../foo`);

    await expect(forceRemove("link/../foo")).rejects.toThrow("not a worktree of this repository");
    expect(await Bun.file(join(target, "keep.txt")).exists()).toBe(true);
    expect(await pathExists(added.path)).toBe(true);
  });

  test("refuses when the repository's worktree entries are links", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "foo", repoPath: repo.root });
    const entry = join(repo.root, "worktrees", "foo");
    const elsewhere = join(repo.root, "elsewhere");
    await rename(entry, elsewhere);
    await symlink(elsewhere, entry);
    await rm(added.path, { recursive: true });

    await expect(forceRemove("foo")).rejects.toThrow("contains links");
    expect(await pathExists(join(elsewhere, "HEAD"))).toBe(true);
  });

  test("keeps empty folders behind a link when the checkout is gone", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "feat/sub/foo", repoPath: repo.root });
    const elsewhere = join(repo.root, "elsewhere");
    await rename(join(repo.root, ".worktrees", "feat"), elsewhere);
    await symlink(elsewhere, join(repo.root, ".worktrees", "feat"));
    await rm(added.path, { recursive: true });

    await forceRemove("feat/sub/foo");

    expect(await pathExists(join(elsewhere, "sub"))).toBe(true);
    expect(await git(["worktree", "list"], repo.root)).not.toContain("foo");
  });

  test("refuses before clean.wt.sh runs", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "foo", repoPath: repo.root });
    await writeHook(repo.root, "clean.wt.sh", 'touch "$WT_ROOT/hook-ran"');
    await rm(join(added.path, ".git"));

    await expect(forceRemove("foo")).rejects.toThrow("not a worktree of this repository");
    expect(await pathExists(join(repo.root, "hook-ran"))).toBe(false);
    expect(await pathExists(added.path)).toBe(true);
  });

  test("removes worktrees in a worktrees folder the user linked elsewhere", async () => {
    repo = await createTestRepo({ bare: true });
    const elsewhere = join(repo.root, "elsewhere");
    await mkdir(elsewhere);
    await symlink(elsewhere, join(repo.root, ".worktrees"));
    await executeAdd({ name: "feat/foo", repoPath: repo.root });
    expect(await pathExists(join(elsewhere, "feat", "foo"))).toBe(true);

    await forceRemove("feat/foo");

    expect(await pathExists(join(elsewhere, "feat"))).toBe(false);
    expect(await git(["worktree", "list"], repo.root)).not.toContain("foo");
  });

  test("removes a worktree whose parent folder was moved and linked back", async () => {
    repo = await createTestRepo({ bare: true });
    await executeAdd({ name: "feat/foo", repoPath: repo.root });
    const elsewhere = join(repo.root, "elsewhere");
    await rename(join(repo.root, ".worktrees", "feat"), elsewhere);
    await symlink(elsewhere, join(repo.root, ".worktrees", "feat"));

    await forceRemove("feat/foo");

    expect(await pathExists(join(elsewhere, "foo"))).toBe(false);
    expect(await pathExists(elsewhere)).toBe(true);
    expect(await git(["worktree", "list"], repo.root)).not.toContain("foo");
  });

  test("removes only the link of a worktree that was moved and linked back", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "foo", repoPath: repo.root });
    const elsewhere = join(repo.root, "elsewhere");
    await rename(added.path, elsewhere);
    await symlink(elsewhere, added.path);

    await forceRemove("foo");

    expect(await pathExists(added.path)).toBe(false);
    expect(await Bun.file(join(elsewhere, "README.md")).exists()).toBe(true);
    expect(await git(["worktree", "list"], repo.root)).not.toContain("foo");
  });

  test("deleting an unmerged branch without force warns instead of failing", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "unmerged", repoPath: repo.root });
    await git(["config", "user.email", "test@example.com"], added.path);
    await git(["config", "user.name", "Test"], added.path);
    await Bun.write(join(added.path, "new.txt"), "work\n");
    await git(["add", "."], added.path);
    await git(["commit", "-m", "work"], added.path);
    const warnings: string[] = [];

    const result = await executeRemove(
      { name: "unmerged", repoPath: repo.root, deleteBranch: true, force: false },
      { log: () => {}, warn: (message) => warnings.push(message) },
    );

    expect(result.removed).toBe(true);
    expect(result.branchDeleted).toBe(false);
    expect(warnings.join("\n")).toContain("could not delete branch 'unmerged'");
    expect(await branchExists(repo.root, "unmerged")).toBe(true);
  });

  test("deletes an untouched branch based on origin/main even when local main lags", async () => {
    repo = await createTestRepo({ bare: true });
    await enableOriginTracking(repo.root);
    const seed = seedPath(repo.root);
    await Bun.write(join(seed, "ahead.txt"), "ahead\n");
    await git(["add", "ahead.txt"], seed);
    await git(["commit", "-m", "ahead"], seed);
    await git(["fetch", "--quiet", "origin"], repo.root);
    const added = await executeAdd({ name: "untouched", repoPath: repo.root });
    expect(added.base).toBe("origin/main");
    // Local main (the bare HEAD) is behind origin/main, so `git branch -d` alone would refuse.
    expect(await git(["rev-parse", "HEAD"], repo.root)).not.toBe(
      await git(["rev-parse", "origin/main"], repo.root),
    );
    const warnings: string[] = [];

    const result = await executeRemove(
      { name: "untouched", repoPath: repo.root, deleteBranch: true, force: false },
      { log: () => {}, warn: (message) => warnings.push(message) },
    );

    expect(result.branchDeleted).toBe(true);
    expect(warnings).toEqual([]);
    expect(await branchExists(repo.root, "untouched")).toBe(false);
  });

  test("warns instead of throwing when the merged-into-remote fallback delete fails", async () => {
    repo = await createTestRepo({ bare: true });
    await enableOriginTracking(repo.root);
    const seed = seedPath(repo.root);
    await Bun.write(join(seed, "ahead.txt"), "ahead\n");
    await git(["add", "ahead.txt"], seed);
    await git(["commit", "-m", "ahead"], seed);
    await git(["fetch", "--quiet", "origin"], repo.root);
    await executeAdd({ name: "held", repoPath: repo.root });
    // A stale lock file makes both -d and -D fail while --is-ancestor still works.
    await Bun.write(join(repo.root, "refs", "heads", "held.lock"), "");
    const warnings: string[] = [];

    const result = await executeRemove(
      { name: "held", repoPath: repo.root, deleteBranch: true, force: false },
      { log: () => {}, warn: (message) => warnings.push(message) },
    );

    expect(result.removed).toBe(true);
    expect(result.branchDeleted).toBe(false);
    expect(warnings.join("\n")).toContain("could not delete branch 'held'");
    expect(await branchExists(repo.root, "held")).toBe(true);
  });

  test("still keeps a branch with commits beyond origin/main", async () => {
    repo = await createTestRepo({ bare: true });
    await enableOriginTracking(repo.root);
    const added = await executeAdd({ name: "real-work", repoPath: repo.root });
    await git(["config", "user.email", "test@example.com"], added.path);
    await git(["config", "user.name", "Test"], added.path);
    await Bun.write(join(added.path, "new.txt"), "work\n");
    await git(["add", "."], added.path);
    await git(["commit", "-m", "work"], added.path);

    const result = await executeRemove({
      name: "real-work",
      repoPath: repo.root,
      deleteBranch: true,
      force: false,
    });

    expect(result.branchDeleted).toBe(false);
    expect(await branchExists(repo.root, "real-work")).toBe(true);
  });

  test("force-deletes an unmerged branch with forceBranch", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "unmerged", repoPath: repo.root });
    await git(["config", "user.email", "test@example.com"], added.path);
    await git(["config", "user.name", "Test"], added.path);
    await Bun.write(join(added.path, "new.txt"), "work\n");
    await git(["add", "."], added.path);
    await git(["commit", "-m", "work"], added.path);

    const result = await executeRemove({
      name: "unmerged",
      repoPath: repo.root,
      deleteBranch: true,
      force: false,
      forceBranch: true,
    });

    expect(result.branchDeleted).toBe(true);
    expect(await branchExists(repo.root, "unmerged")).toBe(false);
  });

  test("keeps a sibling worktree's parent directory when pruning", async () => {
    repo = await createTestRepo({ bare: true });
    await executeAdd({ name: "feat/one", repoPath: repo.root });
    await executeAdd({ name: "feat/two", repoPath: repo.root });

    await executeRemove({
      name: "feat/one",
      repoPath: repo.root,
      deleteBranch: true,
      force: false,
    });

    expect(await pathExists(join(repo.root, ".worktrees", "feat", "two"))).toBe(true);
    const reused = await executeAdd({ name: "feat/one", repoPath: repo.root });
    expect(reused.created).toBe(true);
  });
});

describe("executeRemove detaching the checkout", () => {
  const trashOf = (root: string) => join(root, ".worktrees", TRASH_DIR);

  /** The background deletion finishes on its own schedule; poll for its outcome. */
  async function waitFor(condition: () => Promise<boolean>): Promise<boolean> {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await condition()) return true;
      await Bun.sleep(50);
    }
    return false;
  }

  test("unregisters at once and deletes the files in the background", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "feat/foo", repoPath: repo.root });
    await Bun.write(join(added.path, "node_modules", "dep", "index.js"), "untracked\n");

    await executeRemove({
      name: "feat/foo",
      repoPath: repo.root,
      deleteBranch: false,
      force: true,
    });

    expect(await pathExists(added.path)).toBe(false);
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
    expect(await waitFor(async () => (await readdir(trashOf(repo.root))).length === 0)).toBe(true);
  });

  test("refuses when clean.wt.sh leaves the worktree dirty", async () => {
    repo = await createTestRepo({ bare: true });
    await writeHook(repo.root, "clean.wt.sh", "echo late > leftover.txt");
    const added = await executeAdd({ name: "late", repoPath: repo.root });

    await expect(
      executeRemove({ name: "late", repoPath: repo.root, deleteBranch: false, force: false }),
    ).rejects.toThrow("after clean.wt.sh ran");
    expect(await Bun.file(join(added.path, "leftover.txt")).text()).toBe("late\n");
  });

  test("moves the checkout back when git refuses the removal", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "locked", repoPath: repo.root });
    await git(["worktree", "lock", added.path], repo.root);

    await expect(
      detachWorktree(repo.root, added.path, join(repo.root, ".worktrees")),
    ).rejects.toThrow(/locked/i);
    expect(await Bun.file(join(added.path, "README.md")).exists()).toBe(true);
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).toContain(added.path);
  });

  test("deletes the branch even when run from inside the worktree it removes", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "from-inside", repoPath: repo.root });
    const script = join(repo.root, "remove-from-inside.ts");
    await Bun.write(
      script,
      `import { executeRemove } from ${JSON.stringify(join(import.meta.dir, "remove.ts"))};
const result = await executeRemove({
  name: "from-inside", repoPath: process.cwd(), deleteBranch: true, forceBranch: true, force: true,
});
console.log(result.branchDeleted);`,
    );

    const child = Bun.spawn(["bun", script], {
      cwd: added.path,
      stdout: "pipe",
      stderr: "inherit",
    });

    expect((await new Response(child.stdout).text()).trim()).toBe("true");
    expect(await child.exited).toBe(0);
  });

  test("deletes only its own checkout from the trash", async () => {
    repo = await createTestRepo({ bare: true });
    // Another removal's checkout, possibly still registered while it is parked here.
    const other = join(trashOf(repo.root), "other-1234", "file.txt");
    await Bun.write(other, "in flight\n");
    await executeAdd({ name: "next", repoPath: repo.root });

    await executeRemove({ name: "next", repoPath: repo.root, deleteBranch: false, force: false });

    const onlyOtherLeft = async () => (await readdir(trashOf(repo.root))).join() === "other-1234";
    expect(await waitFor(onlyOtherLeft)).toBe(true);
    expect(await Bun.file(other).text()).toBe("in flight\n");
  });

  test("falls back to git's own removal when the checkout cannot be parked", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "fallback", repoPath: repo.root });
    // A file where the trash directory belongs makes parking fail.
    await Bun.write(trashOf(repo.root), "not a directory\n");

    await executeRemove({
      name: "fallback",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });

    expect(await pathExists(added.path)).toBe(false);
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
  });

  test("detaches a worktree of a regular repository", async () => {
    repo = await createTestRepo();
    const added = await executeAdd({ name: "regular", repoPath: repo.root });

    await executeRemove({ name: "regular", repoPath: repo.root, deleteBranch: true, force: false });

    expect(await pathExists(added.path)).toBe(false);
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
    expect(await waitFor(async () => (await readdir(trashOf(repo.root))).length === 0)).toBe(true);
  });
});

describe("executeRemove with submodules", () => {
  async function repoWithSubmodule(): Promise<{ subUrl: string }> {
    repo = await createTestRepo({ bare: true });
    const parent = dirname(repo.root);
    const subDir = join(parent, "submodule-origin");
    await git(["init", "--initial-branch=main", subDir], parent);
    await git(["config", "user.email", "test@example.com"], subDir);
    await git(["config", "user.name", "Test"], subDir);
    await Bun.write(join(subDir, "tracked.txt"), "v1\n");
    await git(["add", "-A"], subDir);
    await git(["commit", "-m", "initial submodule commit"], subDir);
    return { subUrl: subDir };
  }

  async function addSubmoduleTo(
    worktreePath: string,
    subUrl: string,
    name = "mysub",
  ): Promise<void> {
    await git(["-c", "protocol.file.allow=always", "submodule", "add", subUrl, name], worktreePath);
    await git(
      [
        "-c",
        "user.email=test@example.com",
        "-c",
        "user.name=Test",
        "commit",
        "-m",
        "add submodule",
      ],
      worktreePath,
    );
  }

  test("removes a clean worktree containing a submodule without user force", async () => {
    const { subUrl } = await repoWithSubmodule();
    const added = await executeAdd({ name: "with-sub", repoPath: repo.root });
    await addSubmoduleTo(added.path, subUrl);

    const declined = await git(["worktree", "remove", added.path], repo.root).catch(
      (error: unknown) => error,
    );
    expect(String(declined)).toContain("submodules cannot be moved or removed");
    expect((await planRemove({ name: "with-sub", repoPath: repo.root })).dirty).toBe(false);

    await executeRemove({
      name: "with-sub",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });

    expect(await Bun.file(join(added.path, "mysub", ".git")).exists()).toBe(false);
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
  });

  test("requires force for modified submodule contents", async () => {
    const { subUrl } = await repoWithSubmodule();
    const added = await executeAdd({ name: "dirty-sub", repoPath: repo.root });
    await addSubmoduleTo(added.path, subUrl);
    await Bun.write(join(added.path, "mysub", "tracked.txt"), "modified\n");

    expect((await planRemove({ name: "dirty-sub", repoPath: repo.root })).dirty).toBe(true);
    await expect(
      executeRemove({ name: "dirty-sub", repoPath: repo.root, deleteBranch: false, force: false }),
    ).rejects.toThrow(/uncommitted or untracked/i);
  });

  // Deliberate: dirty is what `git status` reports, so content hidden by an
  // ignore setting is deleted by a non-forced removal (see worktreeStatus).
  test("respects ignore=all configured for a submodule", async () => {
    const { subUrl } = await repoWithSubmodule();
    const added = await executeAdd({ name: "ignored-dirty-sub", repoPath: repo.root });
    await addSubmoduleTo(added.path, subUrl);
    await git(["config", "submodule.mysub.ignore", "all"], added.path);
    await Bun.write(join(added.path, "mysub", "untracked-ignored"), "x\n");

    expect((await planRemove({ name: "ignored-dirty-sub", repoPath: repo.root })).dirty).toBe(
      false,
    );
    await executeRemove({
      name: "ignored-dirty-sub",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
  });

  test("does not guard commits inside a submodule that no remote has", async () => {
    const { subUrl } = await repoWithSubmodule();
    const added = await executeAdd({ name: "unpushed-sub", repoPath: repo.root });
    await addSubmoduleTo(added.path, subUrl);
    const sub = join(added.path, "mysub");
    await Bun.write(join(sub, "tracked.txt"), "v2\n");
    await git(
      ["-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-am", "local only"],
      sub,
    );
    await git(
      ["-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-am", "bump"],
      added.path,
    );

    // A design decision: dirtiness is the only removal guard.
    expect((await planRemove({ name: "unpushed-sub", repoPath: repo.root })).dirty).toBe(false);
    await executeRemove({
      name: "unpushed-sub",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
  });

  test("respects a committed ignore=all in a nested submodule", async () => {
    const { subUrl: deepUrl } = await repoWithSubmodule();
    const midUrl = join(dirname(repo.root), "mid-origin");
    await git(["init", "--initial-branch=main", midUrl], dirname(repo.root));
    await git(["-c", "protocol.file.allow=always", "submodule", "add", deepUrl, "deep"], midUrl);
    await git(["config", "-f", ".gitmodules", "submodule.deep.ignore", "all"], midUrl);
    await git(
      ["-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-am", "add deep"],
      midUrl,
    );

    const added = await executeAdd({ name: "nested-sub", repoPath: repo.root });
    await git(["-c", "protocol.file.allow=always", "submodule", "add", midUrl, "mid"], added.path);
    await git(
      ["-c", "protocol.file.allow=always", "submodule", "update", "--init", "--recursive"],
      added.path,
    );
    await git(
      ["-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-am", "add mid"],
      added.path,
    );
    await Bun.write(join(added.path, "mid", "deep", "ignored.txt"), "x\n");

    expect((await planRemove({ name: "nested-sub", repoPath: repo.root })).dirty).toBe(false);
    await executeRemove({
      name: "nested-sub",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
  });

  test("reports a changed submodule as one gitlink line", async () => {
    const { subUrl } = await repoWithSubmodule();
    const added = await executeAdd({ name: "counted-sub", repoPath: repo.root });
    await addSubmoduleTo(added.path, subUrl);
    await Bun.write(join(added.path, "mysub", "untracked.txt"), "x\n");
    await git(["mv", "tracked.txt", "renamed.txt"], join(added.path, "mysub"));

    expect(await worktreeStatus(added.path)).toEqual({ ok: true, value: [" M mysub"] });
  });

  test("formats a rename with both of its paths", async () => {
    const { subUrl } = await repoWithSubmodule();
    const added = await executeAdd({ name: "renamed-top", repoPath: repo.root });
    await addSubmoduleTo(added.path, subUrl);
    await Bun.write(join(added.path, "old name.txt"), "x\n");
    await git(["add", "old name.txt"], added.path);
    await git(["-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-m", "add"], added.path);
    await git(["mv", "old name.txt", "new name.txt"], added.path);

    expect(await worktreeStatus(added.path)).toEqual({
      ok: true,
      value: ["R  old name.txt -> new name.txt"],
    });
  });

  test("keeps a submodule path containing a space verbatim", async () => {
    const { subUrl } = await repoWithSubmodule();
    const added = await executeAdd({ name: "spaced-sub", repoPath: repo.root });
    await addSubmoduleTo(added.path, subUrl, "my sub dir");
    await Bun.write(join(added.path, "my sub dir", "untracked.txt"), "x\n");

    expect(await worktreeStatus(added.path)).toEqual({ ok: true, value: [" M my sub dir"] });
  });

  test("removes a worktree whose modules directory holds no object store", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "empty-modules", repoPath: repo.root });
    const gitDir = (
      await git(["rev-parse", "--path-format=absolute", "--git-dir"], added.path)
    ).trim();
    await mkdir(join(gitDir, "modules"), { recursive: true });

    const declined = await git(["worktree", "remove", added.path], repo.root).catch(
      (error: unknown) => error,
    );
    expect(String(declined)).toContain("submodules cannot be moved or removed");
    await executeRemove({
      name: "empty-modules",
      repoPath: repo.root,
      deleteBranch: false,
      force: false,
    });
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
  });

  test("an unreadable status needs force but does not block a forced removal", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "broken", repoPath: repo.root });
    const gitDir = await git(["rev-parse", "--path-format=absolute", "--git-dir"], added.path);
    await Bun.write(join(gitDir.trim(), "index"), "");

    const plan = await planRemove({ name: "broken", repoPath: repo.root });
    expect(plan.dirty).toBe(true);
    await expect(
      executeRemove({ name: "broken", repoPath: repo.root, deleteBranch: false, force: false }),
    ).rejects.toThrow(/uncommitted or untracked/i);

    await executeRemove({ name: "broken", repoPath: repo.root, deleteBranch: false, force: true });
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).not.toContain(added.path);
  });

  test("does not escalate a locked worktree", async () => {
    repo = await createTestRepo({ bare: true });
    const added = await executeAdd({ name: "locked", repoPath: repo.root });
    await git(["worktree", "lock", added.path], repo.root);

    await expect(
      executeRemove({ name: "locked", repoPath: repo.root, deleteBranch: false, force: false }),
    ).rejects.toThrow(/lock/i);
    expect(await git(["worktree", "list", "--porcelain"], repo.root)).toContain(added.path);
  });
});
