---
name: loxel
description: >-
  Drives the Loxel IDE with the `loxel` CLI: show the user a file, folder, page or PR in Loxel,
  drive a Loxel browser tab (click, fill, screenshot, console) with `loxel browser-use`, start a
  dev server, watcher or another agent in a new Loxel terminal, or list, move, focus and close
  the tabs open in a worktree.
  Use when the user mentions Loxel or wants something opened, tested in a browser, or run where they
  can see it.
---

# Working inside Loxel

Loxel is a desktop IDE for agentic coding. If `LOXEL=1` is set, you are running in one of its terminal panels, in a window the user also uses for editors, diffs, browser panels and other terminals. Use the `loxel` CLI to put things in front of them instead of only describing them.

- **Projects and worktrees.** The sidebar lists the user's projects (git repositories) and their worktrees, often under `<repo>/.worktrees/<name>`. Each worktree keeps its own panel layout, and the window shows one at a time, so the user may be looking at another worktree than yours. Removing a worktree ends its terminals, yours included, about a minute later: make `wt rm` one of your last commands.
- **Environment.** Loxel terminals set `LOXEL=1`, `LOXEL_WORKTREE` (your worktree; unset in Home, the layout with no worktree), `LOXEL_SOCKET` (the CLI's way in), `LOXEL_WINDOW_ID` and `LOXEL_TERMINAL_ID` (this terminal, which the CLI reports as where a request came from).

## The `loxel` CLI

```sh
loxel src/upload/client.ts          # open a file in an editor tab, in the background
loxel --focus docs/                 # reveal a folder in the file tree (folders need --focus)
loxel http://localhost:5173         # open a page in a browser panel
page=$(loxel --browser-use http://localhost:5173)  # a page to drive: loxel browser-use "$page" snapshot
loxel terminal --title dev -- pnpm dev # start a command in a new terminal tab
loxel tabs --json                   # list the tabs open in your worktree, to move, focus or close them
loxel --version
```

On success the commands that open something print nothing and exit 0. Errors print `loxel: <message>` and exit 1, and there is no `--help` (`loxel --help` fails and prints the usage). With no Loxel window open, it says the open waits for the next window: don't retry. If it says `Loxel's socket <path> is outside this sandbox`, ask the user to allow that path or to run the command. If `command -v loxel` finds nothing, tell the user, and write paths and URLs in your replies instead.

Relative paths resolve against your current directory and take no `:line` suffix. A file opens in the worktree that contains it: `.md` in a live-preview editor, `.excalidraw` in a canvas, media in a viewer, anything else in a code editor. Several targets in one command open in order.

## More

- [browser.md](browser.md): opening pages and PRs, incognito tabs, and testing a page yourself: `--browser-use` and `loxel browser-use` to click, fill, read the console and take screenshots, or another CDP tool.
- [terminals.md](terminals.md): starting dev servers, watchers and other agents in new terminals, and the user's setting that may ask first.
- [layout.md](layout.md): which worktree a panel opens in, where in the layout (`--split`, `--group`, `--replace`), and focus.
- [tabs.md](tabs.md): listing the tabs open in your worktree or another one, and whether their terminals still run; moving, focusing and closing them, and merging or maximizing groups; and links that take the user to a worktree or tab from a page you build, such as a dashboard of your agents.

## Keep the user oriented

- Open in the background and mention it; use `--focus` only when the user asked to see something or the hand-off is the point, since it switches their window to your worktree.
- Open what the user needs next (the file to review, the page you built, the PR you created), not every file you touch.
- In replies, write file references as absolute paths, each on its own line, with an optional `:line` or `:line:col` suffix: Loxel makes them Cmd-clickable in terminal output, and URLs too.
