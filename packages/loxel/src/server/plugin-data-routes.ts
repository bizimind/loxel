/**
 * Reads and program runs for plugins (`POST /api/plugin-data`), asked by Electron main after it checked the plugin's
 * permissions (src/electron/plugin-calls.ts). Answers hold no absolute paths, since those give away
 * the user's name. See docs/PLUGINS.md.
 */
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { type PluginDataRequest, PluginDataRequestSchema } from "@/api/plugin-data-model";
import type { Project } from "@/api/project-model";
import { PluginError, pluginErrorMessage } from "@/plugins/plugin-error";

import { getLog, getStatus, listWorktrees } from "./git-commands";
import { logger } from "./logger";
import { isInside, pathOutsideWorktree } from "./path-containment";
import { error, json } from "./response-helpers";
import type { ProjectState } from "./server-state";
import { type Env, buildSpawnEnv } from "./shell-env";
import { measureSpawn } from "./spawn-metrics";

const log = logger.child("server");

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 5 * 1024 * 1024;
const PROGRAM_TIMEOUT_MS = 30_000;

export interface PluginDataContext {
  findProjectForPath: (path: string) => Pick<ProjectState, "cwd" | "worktreesDir"> | undefined;
  listProjects: () => Promise<Pick<Project, "name" | "path">[]>;
  /** The environment programs run with. */
  spawnEnv?: () => Env;
}

export async function handlePluginDataRequest(
  req: Request,
  ctx: PluginDataContext,
): Promise<Response> {
  const body = PluginDataRequestSchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return error("Invalid plugin data request");
  try {
    return json({ value: await read(body.data, ctx) });
  } catch (err) {
    if (!(err instanceof PluginError)) log.warn("Could not read for a plugin", { error: err });
    return error(pluginErrorMessage(err));
  }
}

async function read(request: PluginDataRequest, ctx: PluginDataContext): Promise<unknown> {
  if (request.type === "worktrees") return allWorktrees(ctx);
  const { worktree } = request;
  const project = ctx.findProjectForPath(worktree);
  if (!project) throw new PluginError("The worktree is not open in Loxel");
  switch (request.type) {
    case "git-status": {
      const { branch, upstream, ahead, behind, ...files } = await getStatus(worktree);
      return { branch, upstream, ahead, behind, ...files, commit: undefined };
    }
    case "git-log": {
      const commits = await getLog(worktree, { limit: request.limit });
      return commits.map(({ hash, message, author, authorDate }) => ({
        hash,
        message,
        author,
        date: authorDate,
      }));
    }
    case "read-file":
      return readText(await containedPath(worktree, request.path, project.worktreesDir));
    case "list-files":
      return list(await containedPath(worktree, request.path, project.worktreesDir));
    case "run-program":
      return runProgram(worktree, request.program, request.args, (ctx.spawnEnv ?? buildSpawnEnv)());
    default: {
      const exhaustive: never = request;
      throw new Error(`Unknown request: ${String(exhaustive)}`);
    }
  }
}

async function allWorktrees(ctx: PluginDataContext) {
  const lists = await Promise.all(
    (await ctx.listProjects()).map(async (project) => {
      // A project whose folder is gone has none.
      const worktrees = await listWorktrees(project.path).catch(() => []);
      return worktrees.map((worktree) => ({
        name: path.basename(worktree.path),
        branch: worktree.branch,
        project: project.name,
      }));
    }),
  );
  return lists.flat();
}

/**
 * The real path of `relative` in the worktree, links followed. Refuses what is outside it, its Git
 * data (whose config can hold passwords), and the project's other worktrees, which can be in a
 * folder inside this one.
 */
async function containedPath(
  worktree: string,
  relative: string,
  worktreesDir: string,
): Promise<string> {
  const refused = new PluginError("No such file in the worktree");
  if (path.isAbsolute(relative) || relative.includes("\0")) throw refused;
  const orRefuse = () => {
    throw refused;
  };
  const root = await realpath(worktree).catch(orRefuse);
  const file = await realpath(path.join(root, relative)).catch(orRefuse);
  if (!isInside(file, root)) throw refused;
  // macOS finds `.git` by any case.
  const parts = path.relative(root, file).toLowerCase().split(path.sep);
  if (parts.includes(".git")) throw refused;
  const others = await realpath(worktreesDir).catch(() => worktreesDir);
  if (isInside(file, others) && !isInside(root, others)) throw refused;
  return file;
}

async function readText(file: string): Promise<string> {
  const info = await stat(file);
  if (!info.isFile()) throw new PluginError("Not a file");
  if (info.size > MAX_FILE_BYTES) throw new PluginError("The file is larger than 2 MB");
  const text = await readFile(file, "utf8");
  if (text.includes("\0")) throw new PluginError("Not a text file");
  return text;
}

async function list(directory: string) {
  if (!(await stat(directory)).isDirectory()) throw new PluginError("Not a folder");
  const entries = await readdir(directory, { withFileTypes: true });
  return entries
    .filter((entry) => entry.name.toLowerCase() !== ".git")
    .map((entry) => ({
      name: entry.name,
      type: entry.isDirectory() ? "folder" : entry.isSymbolicLink() ? "link" : "file",
    }));
}

/** Run a program the user allowed, without a shell. It can do whatever the user can with it. */
async function runProgram(worktree: string, name: string, args: readonly string[], env: Env) {
  // The user allowed the program they have, not one the repository ships under the same name.
  const PATH = pathOutsideWorktree(env.PATH ?? "", worktree);
  const program = Bun.which(name, { PATH });
  if (!program || isInside(await realpath(program), await realpath(worktree))) {
    throw new PluginError(`"${name}" is not installed`);
  }
  const child = measureSpawn("plugin-program", () =>
    Bun.spawn([program, ...args], {
      cwd: worktree,
      env: { ...env, PATH, NO_COLOR: "1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: PROGRAM_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
    }),
  );
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (child.exitCode === null) {
    throw new PluginError(`"${name}" was stopped: it ran over 30 seconds or printed over 5 MB`);
  }
  return { exitCode: child.exitCode, stdout, stderr };
}
