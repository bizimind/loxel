/**
 * Build the server (which embeds the terminal host), the standalone CLI, and language servers,
 * with the host build ID embedded in the server:
 *
 *   bun scripts/build-server.ts compile     # build/loxel-server
 *   bun scripts/build-server.ts cli         # build/loxel
 *   bun scripts/build-server.ts standalone  # compile + cli + language servers in parallel
 *   bun scripts/build-server.ts bundle      # dist/server/, run with `bun dist/server/index.js`
 *
 * The ID is computed from the host's code before building (host-build-id.ts), so a server always
 * knows which running hosts are its own generation. See docs/TERMINAL_HOST.md#generations.
 */
import path from "node:path";

import { $ } from "bun";

import { computeHostBuildId } from "../src/terminal-host/host-build-id";
import { TERMINAL_HOST_BUNDLE } from "../src/terminal-host/host-launcher";
import { bunCompileTarget, isCrossCompiling, targetArch } from "./target-arch";

const packageRoot = path.resolve(import.meta.dirname, "..");
const SERVER_ENTRIES = ["src/server/index.ts", "src/server/git-exec-worker.ts"];
const HOST_ENTRY = "src/terminal-host/main.ts";

async function compileServer(): Promise<void> {
  const arch = targetArch();
  const hostBuildId = await computeHostBuildId(path.join(packageRoot, HOST_ENTRY), arch);
  const define = `LOXEL_TERMINAL_HOST_BUILD_ID=${JSON.stringify(hostBuildId)}`;
  const target = bunCompileTarget();
  const targetArgs = target ? ["--target", target] : [];
  console.log(`[build-server] terminal host build ${hostBuildId} (${arch})`);
  await $`bun build ${SERVER_ENTRIES} --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv ${targetArgs} --define ${define} --outfile build/loxel-server`.cwd(
    packageRoot,
  );
}

async function compileCli(): Promise<void> {
  const target = bunCompileTarget();
  const targetArgs = target ? ["--target", target] : [];
  await $`bun build src/cli.ts --compile --no-compile-autoload-bunfig --no-compile-autoload-dotenv ${targetArgs} --outfile build/loxel`.cwd(
    packageRoot,
  );
}

async function bundleServer(): Promise<void> {
  const hostBuildId = await computeHostBuildId(path.join(packageRoot, HOST_ENTRY));
  const define = `LOXEL_TERMINAL_HOST_BUILD_ID=${JSON.stringify(hostBuildId)}`;
  console.log(`[build-server] terminal host build ${hostBuildId}`);
  await Promise.all([
    $`bun build ${SERVER_ENTRIES} --outdir dist/server --target bun --define ${define}`.cwd(
      packageRoot,
    ),
    $`bun build ${HOST_ENTRY} --outfile ${`dist/server/${TERMINAL_HOST_BUNDLE}`} --target bun --define ${define}`.cwd(
      packageRoot,
    ),
  ]);
}

const mode = Bun.argv[2];
if (mode === "compile") {
  await compileServer();
} else if (mode === "cli") {
  await compileCli();
} else if (mode === "standalone") {
  const compileBoth = async (): Promise<void> => {
    // Avoid racing two `bun build --compile --target=...` invocations on a cold cross-compile
    // runtime download into `~/.bun/install/cache`.
    if (isCrossCompiling()) {
      await compileServer();
      await compileCli();
    } else {
      await Promise.all([compileServer(), compileCli()]);
    }
  };
  await Promise.all([
    compileBoth(),
    $`bun scripts/language-server-binaries.ts build`.cwd(packageRoot),
  ]);
} else if (mode === "bundle") {
  await bundleServer();
} else {
  throw new Error("Usage: build-server.ts compile|cli|standalone|bundle");
}
