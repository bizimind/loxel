/**
 * Bundles @astrojs/language-server into a single JS file (`build/astro-ls.js`) that `loxel-server`
 * runs with its own Bun runtime (`BUN_BE_BUN=1`), avoiding a duplicate ~85 MiB Bun binary.
 */

import path from "node:path";

import { resolvePackage } from "./resolve-package";

const LOXEL = path.resolve(import.meta.dir, "..");
const OUTDIR = path.join(LOXEL, "build");

const astroLsDir = resolvePackage("@astrojs/language-server");
const entrypoint = path.join(astroLsDir, "dist/nodeServer.js");

console.log("Bundling @astrojs/language-server...");

const result = await Bun.build({
  entrypoints: [entrypoint],
  target: "bun",
  outdir: OUTDIR,
  naming: "astro-ls.js",
  banner: "delete process.env.BUN_BE_BUN;",
});

if (!result.success) {
  console.error("Bundle step failed:");
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

console.log(`Built: ${path.join(OUTDIR, "astro-ls.js")}`);
