/**
 * Git utilities
 *
 * Find real git binary and execute commands.
 */

import { statSync } from "node:fs";
import { delimiter, join } from "node:path";

import { $ } from "bun";

let cachedRealGit: string | null = null;

/**
 * The directories on PATH after the first one that holds this binary as `git`, without any later
 * ones that hold it too, or all of PATH when none does. Matching is by inode, which sees through
 * symlinks.
 *
 * Directories before it are skipped: a `git` there may be a shim that ran this wrapper, and running
 * it again would start an endless chain of processes.
 */
export function pathAfterSelf(pathEnv: string, selfPath: string): string {
  const selfInode = statSync(selfPath).ino;
  const holdsSelf = (dir: string) => {
    try {
      return statSync(join(dir, "git")).ino === selfInode;
    } catch {
      // No git there, or not a directory that can be read
      return false;
    }
  };
  const dirs = pathEnv.split(delimiter);
  return dirs
    .slice(dirs.findIndex(holdsSelf) + 1)
    .filter((dir) => !holdsSelf(dir))
    .join(delimiter);
}

/**
 * Find the real git binary: the first one on PATH after this wrapper.
 */
export function findRealGit(): string {
  if (cachedRealGit) return cachedRealGit;

  const realGit = Bun.which("git", {
    PATH: pathAfterSelf(process.env.PATH ?? "", process.execPath),
  });
  if (!realGit) {
    throw new Error("Could not find real git binary on PATH after this wrapper");
  }

  cachedRealGit = realGit;
  return cachedRealGit;
}

/**
 * Execute real git with given arguments, replacing current process.
 */
export function execRealGit(args: string[]): never {
  const realGit = findRealGit();
  const result = Bun.spawnSync([realGit, ...args], { stdio: ["inherit", "inherit", "inherit"] });
  process.exit(result.exitCode ?? 0);
}

/**
 * Run a git command and return the result.
 */
export async function runGit(args: string[]): Promise<{ stdout: string; exitCode: number }> {
  const realGit = findRealGit();
  const result = await $`${realGit} ${args}`.quiet().nothrow();
  return { stdout: result.stdout.toString(), exitCode: result.exitCode };
}

/**
 * Get the git directory (.git) for the current repository.
 */
export async function getGitDir(): Promise<string> {
  const result = await runGit(["rev-parse", "--git-dir"]);
  if (result.exitCode !== 0) {
    return ".git";
  }
  return result.stdout.trim();
}
