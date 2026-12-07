/**
 * Bundles yaml-language-server into `build/yaml-language-server.js`, which `loxel-server` runs
 * with its own Bun runtime (`BUN_BE_BUN=1`), avoiding a duplicate ~85 MiB Bun binary.
 */

import path from "node:path";

import { resolvePackage } from "./resolve-package";

const LOXEL = path.resolve(import.meta.dir, "..");
const OUTDIR = path.join(LOXEL, "build");

const yamlLspDir = resolvePackage("yaml-language-server");

console.log("Bundling yaml-language-server...");

const result = await Bun.build({
  entrypoints: [path.join(yamlLspDir, "out/src/server.js")],
  target: "bun",
  outdir: OUTDIR,
  naming: "yaml-language-server.js",
  banner: "delete process.env.BUN_BE_BUN;",
  plugins: [
    {
      name: "stub-l10n",
      setup(build) {
        // The translations' path gets baked in as an absolute CI path when bundled.
        // Translations are non-essential (English fallback).
        build.onLoad({ filter: /nodeTranslationSetup/ }, () => ({
          contents: "export async function setupl10nBundle() {}",
          loader: "js",
        }));

        // 2.0 matches `yaml.schemas` globs with picomatch's defaults (1.24 passed `bash: true`), so
        // `**` and `*` skip dot segments: `**/*.yaml` would miss every file in a worktree under
        // `.worktrees/`, in `.github/`, or named `.something.yaml`. `dot: true` matches them, as
        // Loxel's own `schemaGlobMatches` does for JSON and TOML.
        build.onLoad(
          { filter: /languageservice\/services\/yamlSchemaService\.js$/ },
          async (args) => {
            const source = await Bun.file(args.path).text();
            const options = "noglobstar: false,";
            const matchers = source.split(options).length - 1;
            if (matchers !== 2) {
              throw new Error(
                `Expected 2 picomatch calls with "${options}" in ${args.path}, found ${matchers}: update the dot-segment patch`,
              );
            }
            return { contents: source.replaceAll(options, `${options} dot: true,`), loader: "js" };
          },
        );
      },
    },
  ],
});

if (!result.success) {
  console.error("Bundle step failed:");
  for (const log of result.logs) console.error(log);
  process.exit(1);
}

console.log(`Built: ${path.join(OUTDIR, "yaml-language-server.js")}`);
