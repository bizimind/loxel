# Where panels open

```
open flags: [--split left|right|up|down | --replace] [--group <tab>] [--worktree <path>] [--focus | --no-focus]
```

## Worktrees and windows

- A file or folder opens in your terminal's window, in the worktree that contains it. A path outside every project opens in the Others section of the file tree, except from a Home terminal (no worktree), where it doesn't open and the user sees a notice.
- A folder is only revealed in an open window, so with no window the CLI fails with `No Loxel window is open to show the folder in`. A folder that belongs to a project but to none of its worktrees (a bare repo's root) is refused inside Loxel, which tells the user, while the CLI still exits 0.
- Files in the same command as a URL open in the URL's worktree too. A command of only files opens each in its own worktree. A target that can't be opened prints `loxel: <target>: <message>`, the others still open, and the CLI exits 1.
- `--worktree <path>` opens every target of the command in the worktree containing `<path>`, even a file that belongs to another worktree. It fails if `<path>` isn't in a git repository, and with `No project found for worktree` if that worktree isn't in one of the user's projects. `loxel terminal --worktree <path>` also starts the shell there unless `--cwd` is given. A folder ignores it, with a warning.

## Layout flags

By default a file, URL or terminal opens as a new tab in the group of the user's active tab. The layout flags put it somewhere else:

- `--split left|right|up|down` opens it in a new split on that side of the active tab. Several targets with `--split` share one new split, as tabs.
- `--replace` puts it in the active tab's place and closes that tab. It takes a single target and can't be combined with `--split`.
- `--group <tab>` uses another tab instead of the active one: a file open in a tab (a path, relative to your current directory) or a tab's title as shown on its tab, such as a terminal you named with `--title`. With `--split` the split goes beside that tab, and with `--replace` that tab is replaced. If no open tab matches, the panel opens next to the active tab, Loxel shows the user a message, and the CLI still exits 0.

A file that is already open moves to the requested spot rather than opening twice. Folders ignore layout flags, with a warning. For a file or URL the flags may go before or after it; for `loxel terminal` they go before the command. The user's active tab may not be your terminal, so prefer `--group` with a title you chose when the panel should land next to something specific.

```sh
# A dev server below the active tab, then its tests beside it
loxel terminal --title dev --split down -- pnpm dev
loxel terminal --group dev --split right --title tests -- pnpm test --watch
# Show the page in the group of the file under review
loxel --group src/app.ts http://localhost:5173
```

Use `--replace` sparingly: it closes the user's tab, and a terminal's shell with it. Replacing the tab the user is on shows the replacement there even without focus.

## Focus

Loxel recognizes coding agents by the environment variables they set for their commands (`CLAUDECODE` for Claude Code, `CODEX_SANDBOX` or `CODEX_THREAD_ID` for Codex, `GEMINI_CLI`, `CURSOR_AGENT`, `OPENCODE_CLIENT`, the cross-agent `AI_AGENT`, and a few more). When it recognizes you, your opens default to **no focus**: Loxel isn't brought to the front, the window stays on the worktree the user is looking at, and the panel is added as a background tab, or as a new split that doesn't take the cursor. A panel for another worktree is waiting there when the user switches to it. The user's own `loxel` commands default to focus.

- `--focus` shows the user what you opened: it switches the window to its worktree and activates the tab. Use it when they asked to see something, or when the hand-off is the point.
- `--no-focus` opens in the background explicitly. Pass it if your agent might not be recognized.
- They can't be combined.
