# cc-git-editor

Agent-friendly git commands that don't block. Intercepts `git rebase -i` and `git add -p` to provide non-blocking execution for AI coding agents while preserving normal UX for humans.

## Why?

Interactive git commands like `git rebase -i` and `git add -p` open an editor and block until it closes. This works for humans but breaks agent workflows where:

- The agent can't interact with editors
- Blocking indefinitely wastes context and resources
- The agent needs to edit files with standard tools, not custom protocols

cc-git-editor solves this by detecting agent mode (`CLAUDECODE=1`) and transforming these commands into non-blocking workflows.

## Installation

```bash
pnpm run build

# Install to ~/.local/bin (ad-hoc signing is required on macOS)
cp dist/git dist/agentic-editor dist/continue-rebase dist/apply-staged-edits ~/.local/bin/
for bin in git agentic-editor continue-rebase apply-staged-edits; do codesign -s - ~/.local/bin/$bin; done
```

Ensure `~/.local/bin` is in your PATH before `/usr/bin` so the wrapper intercepts git commands. Keep all four binaries in the same directory: the wrapper launches `agentic-editor` from its own directory and runs the first other git that comes after it on PATH.

## Binaries

| Binary               | Description                                               |
| -------------------- | --------------------------------------------------------- |
| `git`                | Wrapper that intercepts specific commands in agent mode   |
| `agentic-editor`     | Sequence editor that waits for signal instead of blocking |
| `continue-rebase`    | Signals the editor to continue with rebase                |
| `apply-staged-edits` | Applies edited files to git staging area                  |

## Usage

### Interactive Rebase (`git rebase -i`)

**Human mode** (no `CLAUDECODE=1`): Normal git behavior - opens editor, blocks.

**Agent mode** (`CLAUDECODE=1`):

```bash
$ git rebase -i HEAD~3
Starting interactive rebase in agent mode...

Using agent-compatible rebase editor.

Edit the rebase TODO file at: /path/to/.git/rebase-merge/git-rebase-todo

When ready, run: continue-rebase 12345
To abort, run: git rebase --abort
```

The agent can then:

1. Read and edit the todo file at the printed path
2. Run `continue-rebase <pid>` to proceed
3. Handle any conflicts with standard git commands

### Partial Staging (`git add -p`)

**Human mode**: Normal git behavior - interactive hunk selection.

**Agent mode**:

```bash
$ git add -p
Agentic staging mode.

Files copied to: /path/to/.git/.cc-git-editor/staged/
  src/foo.ts
  src/bar.ts

Edit files to show exactly what you want staged.
Remove changes you don't want committed, keep changes you do.

When ready, run: apply-staged-edits
To cancel, run: rm -rf /path/to/.git/.cc-git-editor/staged
```

Only tracked files with unstaged changes (`git diff --name-only`) are copied. The agent can then:

1. Edit the copied files in the staged directory
2. Remove lines/changes that shouldn't be staged
3. Run `apply-staged-edits` to stage the exact content

## Agent Detection

Agent mode is enabled when `CLAUDECODE=1` environment variable is set. Claude Code sets this automatically.

All other git commands pass through to the real git unchanged.

## Development

```bash
pnpm run build                        # Build all binaries into dist/
pnpm run build:git                    # Or one of: build:agentic-editor, build:continue-rebase, build:apply-staged-edits
pnpm run typecheck
```

## License

[FSL-1.1-ALv2](../../LICENSE) — source available for non-competing use; converts to Apache 2.0 after 2 years.
