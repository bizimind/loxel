import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

import { $ } from "bun";

import type { TypeScriptDiagnostic } from "@/api/diagnostics-model";

import { logger } from "./logger";
import { measureSpawn } from "./spawn-metrics";
import { stress } from "./stress-detector";
import { trackTool } from "./tool-runs";
import { resolveTypeScriptBinary } from "./typescript-path";
import { INTERNAL_WORKTREE_PREFIX, REF_PATTERN, symlinkNodeModules } from "./worktree-utils";

const log = logger.child("ts-lsp");

const TSC_TIMEOUT_MS = 30_000;
// The root configs that make a project to check. A tsconfig wins, as it does for a bare `tsc`.
const PROJECT_CONFIG_FILES = ["tsconfig.json", "jsconfig.json"];

// In-memory cache keyed by commit hash (immutable — never needs invalidation)
const cache = new Map<string, TypeScriptDiagnostic[]>();
// In-flight requests deduplication — prevents concurrent worktree creation for the same ref
const inflight = new Map<string, Promise<TypeScriptDiagnostic[]>>();

/**
 * Get TypeScript diagnostics for a git ref by running TypeScript in a detached worktree.
 * For working tree (ref undefined), runs TypeScript directly in cwd.
 */
export async function getDiagnostics(
  cwd: string,
  ref: string | undefined,
): Promise<TypeScriptDiagnostic[]> {
  stress.track("diagnostics", ref ?? "__working_tree__");
  // Only a root config makes a project to check. `tsc` gets it with `-p`, because a bare `tsc`
  // doesn't read a jsconfig: it prints its help text, or falls back to a tsconfig in some ancestor
  // directory, which is not this worktree's project.
  // Working tree: run directly, no cache
  if (!ref) {
    const config = PROJECT_CONFIG_FILES.find((file) => existsSync(join(cwd, file)));
    if (!config) return [];
    return runTypeScriptInDir(cwd, cwd, config, cwd);
  }

  if (!REF_PATTERN.test(ref)) {
    throw new Error(`Invalid ref: ${ref}`);
  }

  const cached = cache.get(ref);
  if (cached) return cached;

  // Deduplicate concurrent requests for the same ref
  const existing = inflight.get(ref);
  if (existing) return existing;

  const promise = runDiagnosticsInWorktree(cwd, ref);
  inflight.set(ref, promise);
  try {
    return await promise;
  } finally {
    inflight.delete(ref);
  }
}

async function runDiagnosticsInWorktree(cwd: string, ref: string): Promise<TypeScriptDiagnostic[]> {
  // Check the ref's tree before paying for a temp worktree checkout. `ls-tree` prints nothing
  // for a missing path and throws for an unknown ref, so a ref that isn't fetched yet isn't cached.
  const tree =
    await $`git -C ${cwd} ls-tree --full-tree --name-only ${ref} -- ${PROJECT_CONFIG_FILES}`.text();
  const config = PROJECT_CONFIG_FILES.find((file) => tree.split("\n").includes(file));
  if (!config) {
    cache.set(ref, []);
    return [];
  }

  const parentDir = (await $`mktemp -d`.text()).trim();
  const tmpDir = join(parentDir, `${INTERNAL_WORKTREE_PREFIX}diag-${ref.slice(0, 8)}`);

  try {
    // Create detached worktree at the ref
    await $`git -C ${cwd} worktree add --detach ${tmpDir} ${ref}`.quiet();

    // Symlink node_modules from main repo
    await symlinkNodeModules(cwd, tmpDir);

    const diagnostics = await runTypeScriptInDir(tmpDir, tmpDir, config, cwd);
    cache.set(ref, diagnostics);
    return diagnostics;
  } finally {
    // Cleanup worktree then temp directory
    try {
      await $`git -C ${cwd} worktree remove --force ${tmpDir}`.quiet();
    } catch {
      // Best-effort
    }
    try {
      rmSync(parentDir, { recursive: true, force: true });
    } catch {
      // Best-effort
    }
  }
}

/**
 * Run TypeScript with --noEmit on a project config in a directory and parse the output.
 * `worktree` is the one it runs for: `dir` can be a temporary checkout.
 */
async function runTypeScriptInDir(
  dir: string,
  stripPrefix: string,
  config: string,
  worktree: string,
): Promise<TypeScriptDiagnostic[]> {
  const tsc = resolveTypeScriptBinary();
  if (!tsc) {
    log.warn("TypeScript compiler not found; skipping diagnostics");
    return [];
  }
  let tempDir: string | undefined;
  try {
    // A config can make `tsc` write outside the project even with `--noEmit`: a build info file for
    // an incremental or composite project, and trace files for `generateTrace`. The command line
    // overrides both with paths in a fresh directory of Loxel's own, which keeps the diagnostics
    // unchanged, unlike turning incremental or composite off. The trace path is an empty file, not
    // a directory, so tracing fails to start and costs nothing; `tsc` prints a "Warning: Failed to
    // start tracing" line, which the diagnostic pattern in `parseTypeScriptDiagnostics` never matches.
    tempDir = mkdtempSync(join(tmpdir(), "loxel-tsc-"));
    const traceSink = join(tempDir, "trace-sink");
    await Bun.write(traceSink, "");
    const args = [
      ...["--noEmit", "--pretty", "false"],
      ...["--tsBuildInfoFile", join(tempDir, "tsconfig.tsbuildinfo")],
      ...["--generateTrace", traceSink],
    ];
    const proc = trackTool(
      { name: "tsc", dir: worktree },
      measureSpawn("tsc", () =>
        Bun.spawn([tsc, ...args, "-p", config], {
          cwd: dir,
          env: { ...process.env, NO_COLOR: "1" },
          stdout: "pipe",
          stderr: "ignore",
        }),
      ),
    );

    // Race against timeout
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), TSC_TIMEOUT_MS);
    });
    const exit = proc.exited;
    const winner = await Promise.race([exit, timeout]);

    if (winner === null) {
      proc.kill();
      await proc.exited;
      // Drain stdout to prevent pipe leak
      await new Response(proc.stdout).text().catch(() => {});
      return [];
    }

    clearTimeout(timer!);
    const output = await new Response(proc.stdout).text();
    if (!output.trim()) return [];

    return parseTypeScriptDiagnostics(output, stripPrefix);
  } catch {
    // TypeScript compiler not found or other spawn error
    return [];
  } finally {
    if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  }
}

/**
 * Parse TypeScript --pretty false output into structured diagnostics.
 * Format: `path(line,col): error TSxxxx: message`
 */
export function parseTypeScriptDiagnostics(
  output: string,
  stripPrefix: string,
): TypeScriptDiagnostic[] {
  const diagnostics: TypeScriptDiagnostic[] = [];
  const pattern = /^(.+)\((\d+),(\d+)\): (error|warning) TS(\d+): (.+)$/gm;

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(output)) !== null) {
    const filePath = match[1]!;
    const line = match[2]!;
    const col = match[3]!;
    const severity = match[4]! as "error" | "warning";
    const code = match[5]!;
    const message = match[6]!;
    const relPath = relative(stripPrefix, resolve(stripPrefix, filePath));

    // Skip diagnostics from node_modules. A jsconfig's `maxNodeModuleJsDepth` makes `tsc` check JS
    // dependencies, and in a temp worktree their real paths lead out through the symlink.
    if (relPath.split(sep).includes("node_modules")) continue;

    diagnostics.push({
      file: relPath,
      line: parseInt(line, 10),
      col: parseInt(col, 10),
      severity,
      code: parseInt(code, 10),
      message,
    });
  }

  return diagnostics;
}
