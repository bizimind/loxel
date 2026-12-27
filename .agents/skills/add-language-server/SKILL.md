---
name: add-language-server
description: Add a new language server to loxel with full integration across all layers (build/download, server manager, server routing, client connection, Monaco registration, highlighting/icons, editor URI scheme, packaging). Use when adding support for a new programming language or file type that needs LSP features like completions, hover, diagnostics, or go-to-definition, including a second server for a language that already has one.
---

# Add Language Server

Integrate a new language server into loxel. A worktree-scoped server is new files plus one import and one entry in `src/server/language-servers.ts`; no other shared list. Architecture: `packages/loxel/docs/LANGUAGE_SERVERS.md`. References:

- `references/server-manager.md`: the manager's hooks, how a server gets its settings, project-provided binaries, and a second server for a language that already has one (basedpyright + ruff).
- `references/existing-integrations.md`: integration matrix and per-server quirks.

This skill covers LSP integration only, not TextMate grammars or monaco-lsp-client internals. Format on save is its own module plus one line in `src/server/language-formatters.ts`, see [Formatting](../../../packages/loxel/docs/LANGUAGE_SERVERS.md#formatting).

## Decision Points

Resolve these with the user before starting:

| Decision            | Default                                   | Alternatives                                                                                           |
| ------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| **Scope**           | Worktree (one subprocess per worktree)    | Global (YAML: one shared subprocess)                                                                   |
| **Connection**      | Lazy (spawned when matching models exist) | Eager (TypeScript: always connected, explicit in `monaco-env.ts`)                                      |
| **Binary source**   | The user's installed tooling              | Bundled, only when easy and license-clean, or with no user toolchain to match (YAML, TOML)             |
| **Repo code**       | Runs none, with the policy's evidence     | Runs it once trusted: set `repoTrustRestriction`, read `repoTrusted` in hooks                          |
| **Settings**        | None                                      | Init options, pushed after `initialized`, or pulled with `workspace/configuration`                     |
| **Overlap**         | Only server for its languages             | A second server on the same languages (ruff next to basedpyright): suppress the features it duplicates |
| **Semantic tokens** | Enabled                                   | Disabled (`disableSemanticTokens = true`) if buggy or TextMate is better                               |
| **Spawn args**      | `["--stdio"]`                             | `["serve"]` (terraform-ls), `["server"]` (ruff), `["lsp"]` (Tombi)                                     |

## Trust policy

Follow [Trust policy](../../../packages/loxel/docs/LANGUAGE_SERVERS.md#trust-policy) for the server and for every linter, formatter, resolver and terminal contributor you add:

- Repository code (build files, dependencies and what an install put in the worktree, a toolchain inside the worktree, config that can name code to load) runs only in a trusted repository. Untrusted, hold it back or restrict it, report what is held back, and follow trust changes.
- Never run a binary git tracks. An ungated tool also takes nothing from the worktree or a version-manager shim, and is asked its version from `/`.
- "Runs no repository code" needs evidence in `docs/languages/<language>.md`: the tool's source or docs, plus a canary that a positive control shows firing elsewhere, covering the oldest version Loxel accepts. Add the language's row to the policy table.

## Steps

All paths are under `packages/loxel/`.

1. **Binary.** Prefer the user's install: running it often runs repository code, so pick it in `resolveBinary` only when `context.repoTrusted`, with a safe bundled fallback or a restricted mode otherwise. Never fetch or install anything automatically; trust doesn't permit that. For a bundled binary, add `scripts/language-servers/<name>.json`: `{ "script": "download-<name>.ts", "resources": ["<binary>"] }` (`resources` are paths under `build/`, staged by base name next to `loxel-server`; add `"platforms": ["darwin"]` for a binary that ships on only some platforms, and `source`, `licenseFile` (under `licenses/`) and `note` when its license needs a notice, which the standalone server bundle ships in `licenses/`). For the release SBOM, a server built from npm packages lists them in `"npm"`; any other adds `"version"`, `"purl"` (with `{version}`, e.g. `"pkg:github/astral-sh/ruff@{version}"`) and `"license"` (SPDX), and its script reads the version with `manifestVersion("<name>")`. A downloaded server pins its file in `"download"`, a URL template with `{version}` and `{target}`, and `"sha256"`, digests by target (the part of the file name the script picks for its platform, such as `"aarch64-apple-darwin.tar.gz"`); `pnpm run pin-hashes <name>` fills `"sha256"` in, and the script reads it with `manifestFile("<name>", target)`. That manifest is all build, packaging, the SBOM, the release workflow and Renovate (`renovate.json`, which bumps the version and runs `pin-hashes` in one pull request) need. The script is one of: `scripts/build-<name>.ts` bundles an NPM package with `Bun.build`, then `bun build --compile` into `build/` (add the package to `dependencies`, which is what ships; `resolvePackage()` locates it; see the yaml-ls l10n stub and the basedpyright shims); `scripts/download-<name>.ts` downloads the manifest's pinned file for its platform, hashed in memory before anything is written or extracted, extracting only the binary (a tarball or Windows zip needs only `downloadReleaseBinary` from `download-release-binary.ts`, as ruff and Tombi do); or a copy script (`copy-typescript.ts`). Run one with `pnpm run build:language-servers <manifest>`. A test that runs the binary guards its suite with `builtBinaryExists` (`src/test/built-binary.ts`) and adds the manifest to the CI test job's build step in `.github/workflows/ci.yml`.
2. **Server manager.** `src/server/<name>-lsp-manager.ts`, from `astro-lsp-manager.ts` (the simplest; leave out its trust fields unless they apply): extend `WorktreeLspManager`, call `super("<name>-lsp")`, implement `resolveBinary` (usually `this.resolveBundledBinary("<binary>", devPath?)`). Everything else is an opt-in hook, see `references/server-manager.md`. A server that runs repository code once trusted states what it leaves out until then in `repoTrustRestriction`. One with no restricted mode at all also sets `runsOnlyWhenTrusted`, and its connection gets no server until the repository is trusted (Astro).
3. **Registration.** `src/server/language-servers.ts`: import the manager and add it to `worktreeLspManagers`, both sorted. Its name gives the route (`/ws/<name>-lsp?wt=`), dispatch, shutdown and log category. If GitHub reports a conflict on this file, `git merge origin/main` resolves it with no edits.
4. **Client.** `src/lib/<name>-lsp-client.ts`: `export default createLspClient({ route: "ws/<name>-lsp", name: "<Server name>", languageId: "<languageId>" | [...ids] })`. The file name is the registration: it connects lazily, its languages get `file://` URIs (unless it sets `keepsEditorUris`, for a language the TypeScript server also serves) and its log category appears in the logs panel. The route also names the client's diagnostics marker owner; `name` is what crash and status-bar notices call the server. Reconnecting after a crash comes with it. A server with read-only documents of its own (a library's sources under its own URI scheme) adds `virtualDocuments: { scheme, read? }`; see [Read-only documents](../../../packages/loxel/docs/LANGUAGE_SERVERS.md#read-only-documents). A language configuration on top of Monaco's goes in a new `src/lib/<language>-language-config.ts` exporting `registerLanguageConfiguration()`; the file name is its registration too.
5. **Docs.** `docs/languages/<language>.md` for what is specific to the language (managers, settings, quirks) and the page `packages/site/src/content/docs/languages/<language>.md` (frontmatter `title` and `description`; it joins the navigation by itself, nested under Language Intelligence). Then add the language to the lists that name every language: the intro of `docs/LANGUAGE_SERVERS.md`, the language-intelligence feature and the `LANGUAGE_SERVERS.md` index line in `packages/loxel/README.md`, that index line in `docs/ARCHITECTURE.md`, and the intro and Other languages section of the site's `language-intelligence.md`.

Only if the language needs it (Go, Rust, C/C++, C#, Java and Kotlin are already covered):

- **Monaco.** If Monaco lacks the language (json, xml, yaml, python and dockerfile are built in), add it with its language configuration to `LOXEL_LANGUAGES` in `src/lib/monaco-languages.ts`, reusing Monaco's built-in `conf` for the same syntax where one exists. A configuration that auto-closes `"""` or `'''` also calls `stepOverTripleQuotesIn` from `src/lib/triple-quote-step-over.ts`.
- **Highlighting and icons.** `src/lib/highlighter.ts` `BUNDLED_LANGUAGES` plus `EXT_TO_LANG` / `FILENAME_TO_LANG`; a Shiki ID that differs from Monaco's goes in `monaco-theme.ts` `LANG_MAP`. A semantic token type with no `DARK_SEMANTIC_RULES` rule keeps its TextMate color, so a rule is only for a deliberate choice. `src/lib/file-icons.tsx`: SVG in `public/icons/`, `EXT_MAP` / `FILE_NAME_MAP`. The Resource Monitor shows that icon for the server through `SERVER_FILES` in `src/components/resource-monitor/ResourceIcon.tsx`.
- **Toolchain environment.** If the language's toolchain must reach terminals (a chosen version on `PATH`, `RUSTUP_TOOLCHAIN`): `src/server/<language>-toolchain-env.ts` exporting a `ToolchainEnvContributor` (`python-toolchain-env.ts` is the example; the interface's comment says what a `PATH` entry must refuse; `PATH` characters are checked for every contributor), plus one import and one entry in `src/server/toolchain-envs.ts`.
- **Toolchain status item.** If the user should see, and usually choose, the toolchain in the status bar: add a descriptor to `src/api/<language>-*-model.ts` and list it in `src/api/toolchain-statuses.ts`; `src/server/<language>-toolchain-status.ts` exporting a `ToolchainStatusModule`, listed in `src/server/toolchain-statuses.ts`; `src/lib/<language>-toolchain-status.ts` exporting a `ToolchainStatusItem`, listed in `src/lib/toolchain-status-items.ts`. One import and one entry in each list; no other shared file. Python is the example, see [Toolchain status items](../../../packages/loxel/docs/LANGUAGE_SERVERS.md#toolchain-status-items). Add the command to the site's keybinding reference.
- **Workspace setup.** If a new worktree needs a restore or install step: `src/server/<language>-setup-suggestions.ts` exporting a `LanguageSetupCommands`, plus one entry in `src/server/language-setup-suggestions.ts`.
- **Resource directory.** An in-place update replaces every resource directory whole, so stale files never linger. Name it without a version, as clangd's is, so an upgrade changes no path.

## Checklist

- [ ] Manifest and binary script
- [ ] Manager with `resolveBinary`, flags and settings hooks, listed in `language-servers.ts`
- [ ] Client module with a default export
- [ ] Language registered, highlighted and iconed, if it was not already
- [ ] `docs/languages/<language>.md`, the site page, and the language lists from step 5
- [ ] `pnpm install` and `pnpm -C packages/loxel run typecheck` pass
