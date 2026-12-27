import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { executeAdd, executeMove, executeRemove } from "@bizimind/wt/lib";

import { createSyncRepo, git, type SyncRepo } from "@/test/git-sync-harness";

import { RegisteredWorktrees } from "./registered-worktrees";

// Each test and the setup spawn git many times; on a loaded machine that takes far longer than the
// default.
setDefaultTimeout(180_000);

const NO_CHANGES = { removed: [], moved: [] };

describe.each(["bare", "regular"] as const)("RegisteredWorktrees, %s repo", (layout) => {
  let repo: SyncRepo;
  let worktrees: RegisteredWorktrees;

  const add = async (name: string) => (await executeAdd({ name, repoPath: repo.root })).path;

  beforeAll(async () => {
    repo = await createSyncRepo(layout);
    worktrees = new RegisteredWorktrees(repo.root);
    await worktrees.refresh();
  });

  afterAll(() => repo?.cleanup());

  test("adding a worktree or changing git config removes nothing", async () => {
    await add("added");
    expect(await worktrees.refresh()).toEqual(NO_CHANGES);
    await git(repo.root, "config", "--local", "loxel.test", "1");
    expect(await worktrees.refresh()).toEqual(NO_CHANGES);
  });

  test("finds the worktree a path is in", async () => {
    const wtPath = await add("containing");
    await worktrees.refresh();
    expect(worktrees.containing(wtPath)).toBe(wtPath);
    expect(worktrees.containing(`${wtPath}/src/a.ts`)).toBe(wtPath);
    expect(worktrees.containing(`${wtPath}-other`)).toBeNull();
  });

  test("wt remove counts as removed, once", async () => {
    const wtPath = await add("to-remove");
    await worktrees.refresh();
    await executeRemove({
      name: "to-remove",
      repoPath: repo.root,
      deleteBranch: true,
      force: true,
    });
    expect(await worktrees.refresh()).toEqual({ removed: [wtPath], moved: [] });
    expect(await worktrees.refresh()).toEqual(NO_CHANGES);
  });

  test("git worktree remove counts as removed", async () => {
    const wtPath = await add("plain-remove");
    await worktrees.refresh();
    await git(repo.root, "worktree", "remove", "--force", wtPath);
    expect(await worktrees.refresh()).toEqual({ removed: [wtPath], moved: [] });
  });

  test("wt mv counts as moved, and a later removal is seen at the new path", async () => {
    const from = await add("before-mv");
    await worktrees.refresh();
    const { path: to } = await executeMove({
      oldName: "before-mv",
      name: "after-mv",
      repoPath: repo.root,
    });
    expect(await worktrees.refresh()).toEqual({ removed: [], moved: [{ from, to }] });

    await executeRemove({ name: "after-mv", repoPath: repo.root, deleteBranch: true, force: true });
    expect(await worktrees.refresh()).toEqual({ removed: [to], moved: [] });
  });

  test("removed and added again between two reads goes unnoticed", async () => {
    await add("again");
    await worktrees.refresh();
    await executeRemove({ name: "again", repoPath: repo.root, deleteBranch: true, force: true });
    await add("again");
    expect(await worktrees.refresh()).toEqual(NO_CHANGES);
  });

  test("a directory deleted by hand is not removed until git forgets the worktree", async () => {
    const wtPath = await add("by-hand");
    await worktrees.refresh();
    rmSync(wtPath, { recursive: true, force: true });
    expect(await worktrees.refresh()).toEqual(NO_CHANGES);
    await git(repo.root, "worktree", "prune", "--expire", "now");
    expect(await worktrees.refresh()).toEqual({ removed: [wtPath], moved: [] });
  });

  test("a worktree moved out of the managed directory is moved, not removed", async () => {
    const from = await add("leaving");
    await worktrees.refresh();
    const to = path.join(path.dirname(repo.primary), `outside-${layout}`);
    await git(repo.root, "worktree", "move", from, to);
    expect(await worktrees.refresh()).toEqual({ removed: [], moved: [{ from, to }] });
    expect(await worktrees.refresh()).toEqual(NO_CHANGES);
    await git(repo.root, "worktree", "remove", "--force", to);
    expect(await worktrees.refresh()).toEqual({ removed: [to], moved: [] });
  });

  test("an admin directory it cannot read counts as nothing having happened", async () => {
    const wtPath = await add("unreadable");
    await worktrees.refresh();
    const adminDir = path.resolve(wtPath, await git(wtPath, "rev-parse", "--git-dir"));
    const gitdirFile = path.join(adminDir, "gitdir");
    const content = readFileSync(gitdirFile, "utf8");
    // Reading a directory where git keeps a file fails with something other than "not found".
    rmSync(gitdirFile);
    mkdirSync(gitdirFile);
    rmSync(wtPath, { recursive: true, force: true });
    expect((await worktrees.refresh()).removed).toEqual([]);

    rmSync(gitdirFile, { recursive: true, force: true });
    writeFileSync(gitdirFile, content);
    await git(repo.root, "worktree", "prune", "--expire", "now");
    expect((await worktrees.refresh()).removed).toEqual([wtPath]);
  });

  test("a list that cannot be read reports nothing and forgets nothing", async () => {
    const wtPath = await add("survives");
    await worktrees.refresh();
    const aside = `${repo.root}-aside`;
    renameSync(repo.root, aside);
    await expect(worktrees.refresh()).rejects.toThrow();
    renameSync(aside, repo.root);

    await executeRemove({ name: "survives", repoPath: repo.root, deleteBranch: true, force: true });
    expect(await worktrees.refresh()).toEqual({ removed: [wtPath], moved: [] });
  });
});
