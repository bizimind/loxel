/**
 * Builds the ESLint language server from microsoft/vscode-eslint into one JS file,
 * `build/eslint-language-server/eslintServer.cjs`, which Loxel runs under the user's Node. The
 * extension publishes no package of its server, so the source comes from its release tag's tarball,
 * pinned in `language-servers/eslint-language-server.json` (see pinned-download.ts) and hashed in
 * memory before anything is extracted. Its npm dependencies are this
 * package's dependencies (they ship), at the versions the tag's `server/package.json` names or newer;
 * `src/server/eslint-language-server.test.ts` runs the bundle to prove a combination works.
 *
 * Not compiled with `bun build --compile`: the server resolves ESLint by forking `process.execPath`
 * and loads project files from disk, and neither works from a compiled binary.
 *
 * An upgrade (Renovate's, or the manifest's version and `pnpm run pin-hashes eslint-language-server`)
 * also raises any dependency below what the new tag's `server/package.json` names; that test, which
 * CI runs on the new bundle, shows whether one is needed.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { BUILD_DIR } from "./download-release-binary";
import { manifestFile, manifestVersion } from "./language-server-manifest";

const TAG = `release/${await manifestVersion("eslint-language-server")}`;
const { url: URL, sha256: SHA256 } = await manifestFile("eslint-language-server", "source");
const ARCHIVE_ROOT = `vscode-eslint-${TAG.replace("/", "-")}`;

// Under `build/`, so that imports resolve from this package's node_modules. Keyed on the tag as well
// as the hash, so a version bump whose hash is not pinned yet downloads, and fails its check,
// instead of building the old source.
const SOURCE_PARENT = path.join(BUILD_DIR, "eslint-language-server-source");
const SOURCE_DIR = path.join(SOURCE_PARENT, `${ARCHIVE_ROOT}-${SHA256}`);
const OUT_DIR = path.join(BUILD_DIR, "eslint-language-server");

async function fetchSource(): Promise<void> {
  if (existsSync(path.join(SOURCE_DIR, "server/src/eslintServer.ts"))) return;

  console.log(`Downloading ${URL}`);
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`Download failed: ${res.status} ${res.statusText}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== SHA256) throw new Error(`SHA256 mismatch: expected ${SHA256}, got ${actual}`);

  // Prune older versioned source directories so restore-keys caches don't accumulate stale trees.
  rmSync(SOURCE_PARENT, { recursive: true, force: true });
  mkdirSync(SOURCE_DIR, { recursive: true });
  const tar = Bun.spawn(
    [
      "tar",
      "xzf",
      "-",
      "-C",
      SOURCE_DIR,
      "--strip-components=1",
      `${ARCHIVE_ROOT}/server/src`,
      `${ARCHIVE_ROOT}/$shared`,
    ],
    { stdin: bytes, stdout: "inherit", stderr: "inherit" },
  );
  if ((await tar.exited) !== 0) throw new Error("Could not extract the server's source");
}

await fetchSource();

const result = await Bun.build({
  entrypoints: [path.join(SOURCE_DIR, "server/src/eslintServer.ts")],
  target: "node",
  format: "cjs",
  outdir: OUT_DIR,
  naming: "[name].cjs",
});
if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("Bundling the ESLint language server failed");
}
console.log(`Built: ${path.join(OUT_DIR, "eslintServer.cjs")}`);
