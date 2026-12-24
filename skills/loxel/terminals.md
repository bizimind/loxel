# Terminals

```
loxel terminal [--cwd <dir>] [--title <name>] [open flags] [--] [command...]
```

```sh
loxel terminal                      # new terminal tab in the current directory
loxel terminal --title tests -- bun test --watch
loxel terminal 'cd web && pnpm dev' # one argument = a shell command line, used as is
```

- `loxel terminal` opens a new terminal tab in your window, with its shell started in `--cwd <dir>` (default: your current directory). The tab goes to the worktree that contains the directory, or to the window's current worktree for a directory outside every worktree, or to Home when the window shows none. Its command starts right away, even when the tab opens in the background or in a worktree the user isn't looking at. A worktree created moments ago inside the project's directory is picked up.
- The new shell is a fresh login shell. It has the user's aliases and shell config but not your environment, so put any variables the command needs in the command itself. The shell stays open after the command exits, and the user can watch the output, scroll back and take over.
- The CLI returns as soon as the tab is requested. It reports neither the command's output nor its exit code, so run the command yourself when you need its result. Use a new terminal for long-running processes the user should see (dev servers, watchers, log tails) or for handing work to another agent.
- The user decides whether your `loxel terminal` runs (Settings > Terminal > When an Agent Starts a Terminal). By default it runs at once. If they chose Ask, nothing starts yet: the CLI prints `loxel: Loxel asks the user before a coding agent starts a terminal. ...` and exits **3**. The terminal starts only if the user chooses Run in Loxel, and you are not told when. Don't retry unless the user asks, and don't work around it: tell the user what the terminal is for and that it waits for their answer. A request still waiting when Loxel quits or restarts is dropped. If they chose Never, the CLI prints `loxel: Loxel's settings do not let coding agents start terminals ...` and exits 1: run the command yourself if you can, or ask the user to. The tab of a terminal you started names you, and the terminal you ran in, as its origin.
- The command is typed into the shell as keystrokes, so keep it on one line. With one argument, that argument is a shell command line used as is (`&&`, pipes and `cd` work). With several arguments, each one is quoted where needed and they are joined into one command, which makes a separate argument the safe way to pass a long prompt. `--` ends `loxel`'s own flags; put it before the command to be safe. `--title` names the tab.

```sh
# Start a dev server in a background tab, then show the user the page
loxel terminal --title dev -- pnpm dev
loxel --focus http://localhost:5173

# Hand a task to a second agent in a fresh worktree of the repo at ~/code/app
git -C ~/code/app fetch origin
git -C ~/code/app worktree add --no-track -b fix/flaky-test ~/code/app/.worktrees/fix/flaky-test origin/main
loxel terminal --cwd ~/code/app/.worktrees/fix/flaky-test --title claude -- claude "Fix the flaky upload test"
```

Create worktrees the way the project already does. If it uses `wt`, `wt add <name>` creates `.worktrees/<name>` and runs the repo's setup hook, which a bare `git worktree add` skips. To show the new worktree nested under yours in Loxel's sidebar, add `--meta loxel-parent-wt=<id>` with your worktree's id from `wt meta get wt-id`. This needs worktree metadata on (`wt init --worktree-metadata on`, which also gives every existing worktree an id). If `wt meta get wt-id` prints nothing, your worktree was created outside `wt`: run `wt init --worktree-metadata on` to give it one.
