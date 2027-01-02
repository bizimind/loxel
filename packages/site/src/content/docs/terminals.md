---
title: Terminals
description: Full PTY sessions that keep running across task switches, find, links, Python, Node and JDK environments, and the variables every terminal starts with.
section: "In the code"
order: 3
# Sections that moved; old links to them keep working.
movedAnchors:
  notifications: /docs/coding-agents#notifications
  the-loxel-cli-inside-a-terminal: /docs/cli
  tui-agents: /docs/coding-agents
  teach-your-agent-about-loxel: /docs/coding-agents#teach-your-agent-about-loxel
---

Loxel's integrated terminals are full PTY sessions. Open as many as you need, run any CLI tool or coding agent, and switch tasks freely — your terminal sessions stay alive and exactly where you left them.

---

## Opening a terminal

Press `Cmd+T` (or `` Ctrl+Shift+` ``) to open a new terminal tab. There is no limit on the number of terminals. Like any panel, terminals can be docked, split, or moved anywhere in your layout. An empty editor area also has a field next to **New Terminal**: type a command and press `Enter` to run it in a new terminal, which stays open at its shell once the command ends, like [`loxel terminal`](/docs/cli). In [Home](/docs/worktrees-and-tasks#home), terminals start in your home folder and belong to no worktree.

To rename a terminal, double-click its tab title, right-click the tab and choose **Rename**, or press `Cmd+Shift+R` while it is the active tab. The name is saved with the layout.

While a terminal runs a tool Loxel knows, such as Claude Code, Codex, Vite, Playwright or Docker, its tab shows that tool's logo with a small prompt badge. Tools started through a script count too: `pnpm dev` shows Vite if that is what it starts. Tools inside `tmux` or over `ssh` are not recognized.

---

## Session persistence

Terminal sessions survive task switches. When you switch to another task — or navigate away to a different panel — the shell and the programs in it keep running. Come back and the session is exactly where you left it, scrollback included. A terminal ends when you close it, when its [worktree is removed](/docs/worktrees-and-tasks#the-worktree-sidebar), or when you quit Loxel and end them. On macOS, Loxel keeps running after you close its last window, and so do your terminals: open a window again and they are all there. A crash doesn't end them either: if Loxel or its background server stops unexpectedly, your shells keep running, and reconnect with their scrollback when Loxel is back, as long as that is within 10 minutes.

A program that ends while Loxel is away, an agent finishing its task for example, loses nothing: when Loxel is back, its panel shows what it printed last and the code it exited with, and the [notifications](/docs/coding-agents#notifications) it raised meanwhile show up. Once no terminal is still running, the ended ones wait 10 minutes for Loxel to come back. A terminal whose panel isn't open yet, in a worktree you aren't looking at for example, shows them whenever you open it. If many terminals end while Loxel is away, the oldest may not keep their output; their panels then say so next to the exit code.

In the rare case that the process keeping your terminals running stops unexpectedly, its terminals end with it, and each one's panel says **[Terminal ended: Loxel's terminal host stopped unexpectedly]** instead of an exit code. If it only stops responding for a while, its terminals keep running: each panel says **[Loxel's terminal host is not responding; this terminal continues once it does]**, new terminals start fine meanwhile, and the output picks up where it left off once it answers again. A terminal that cannot be opened at all says why in its panel.

### One terminal in several windows

A terminal can be open in more than one window at a time. Every window shows it live, and you can type in any of them. The window you last typed in, clicked or switched to sets the terminal's size, and the others show it at that size until you use them. Opening a terminal that another window is using, or reconnecting to it, never resizes it there: the new window shows it at its current size until you use it. Closing the terminal's tab in one window leaves it running in the others; it ends when you close it in the last one.

### Quitting without ending your terminals

Your terminals can keep running while Loxel is closed, so agents and long-running commands go on working. When you open Loxel again, each panel reconnects to its terminal, scrollback included.

When you choose **Quit Loxel** (`Cmd+Q`) while a program is running in a terminal, an agent, a dev server or a build, Loxel asks first. It lists the programs and the task each runs in, and offers:

- **Quit and Keep Terminals** (the default): Loxel quits, and every terminal keeps running, for as long as it takes you to open Loxel again.
- **Quit and End Terminals**: Loxel quits and ends every terminal, as closing them would.
- **Cancel**: Loxel stays open.

Check **Don't ask again** to make your choice the setting below. With every shell at its prompt, Quit Loxel quits at once and ends them, since nothing is running in them.

**When Quitting Loxel** in **Settings > Terminal** sets what Quit Loxel does, and quitting from the Dock or by logging out or shutting down your Mac too:

- **Ask when terminals are running** (the default): as above. When you log out or shut down, Loxel can't ask, and ends them.
- **Keep terminals running**: Quit Loxel keeps them without asking.
- **End terminals**: Quit Loxel ends them without asking.

You can also say what to do as you quit, whatever the setting:

- **Quit and Keep Terminals** (`Cmd+Alt+Q` in the Loxel menu, and the command palette) keeps them. With **Keep terminals running**, the Loxel menu offers **Quit and End Terminals** on `Cmd+Alt+Q` instead.
- **Quit and End Terminals** (the command palette) ends them.
- **Restart Loxel** (in the Loxel menu and the command palette): Loxel quits and opens again, and your terminals keep running through it.

### Updates and your terminals

Installing an update with **Install & Restart** keeps your terminals running the same way. Now and then an update changes how Loxel talks to the shells it keeps running, and can't take over the ones running now. Loxel tells you before you install it:

- The **Update** button in the status bar (at the top right of the window on Home) shows a warning dot, and **Settings > General** says **This update restarts 3 terminals** (or **may restart**, for a release that doesn't say).
- **Install & Restart** asks first, and lists the terminals that still have a program running, such as an agent or a dev server, so you can let them finish. Cancel to install later.

If Loxel ever has to end terminals it can't talk to when it starts, after you install an older version for example, a notification says how many: **3 terminals were ended (incompatible terminal host)**.

### Terminals from an earlier version

After an update, the terminals you kept keep running as they were, on the version of Loxel's terminal engine they started with, while new terminals use the updated one. Such a terminal's tab shows a small clock icon, and its tooltip says so. To move it to the current version, right-click its tab and choose **Restart Terminal**. Loxel asks first, and names the program still running in it when it can tell, since it ends with the shell; then a new shell starts in the same tab and folder.

Scrollback defaults to **50,000 lines**. Adjust it in **Settings > Terminal** — the valid range is 1,000 to 100,000 lines. Every open terminal keeps its scrollback in memory, visible or not, so with many long-running, chatty terminals a lower setting saves memory: a 200-column terminal that has filled all 50,000 lines can hold around 120 MB.

---

## Many busy terminals

With dozens of agents on screen at once, turn on **Fast Rendering (Preview)** in **Settings > Terminal**. Loxel then draws terminals in the background on your graphics card, so typing and moving panels stay smooth however much they print, and terminals you can't see cost nothing until you look at them. It applies to open terminals right away, except ones you started before an update, which may keep the usual rendering until you [restart them](#terminals-from-an-earlier-version).

It is a preview: if something looks wrong, turn it off and your terminals go back to the usual rendering, with everything in them.

---

## Find

Press `Cmd+F` in a terminal to search its output and scrollback. Matches are highlighted as you type; `Enter` / `Shift+Enter` (or `Cmd+G` / `Cmd+Shift+G`) jump to the next / previous match, and `Esc` closes the find bar. Reopening it keeps your last search.

---

## Links

`Cmd`-click a file path in terminal output to open it in the editor. Paths starting with `/`, `./`, `../` or `~/` are always clickable; bare names like `src/index.ts` are clickable when they match a file in the project. A `:line` or `:line:col` suffix jumps to that position. `Cmd`-click a URL to open it in a Loxel [browser panel](/docs/browser); a plain click opens it in your default browser.

---

## Python environments

When a worktree has a Python environment and you [trust the repository](/docs/repository-trust), new terminals in it start with that environment active, much like after `source .venv/bin/activate`: its `python`, `pip` and installed tools come first on `PATH`, and in zsh `VIRTUAL_ENV` is set (your prompt and the `deactivate` command are not changed). Loxel finds the environment the same way as for the [Python language server](/docs/languages/python#python-environment), for example a `.venv` that `uv sync` created or the interpreter you chose for the worktree, and never activates an environment that is committed to the repository; a `venv` setting in `pyrightconfig.json` applies to the type checker only. Terminals opened before the environment existed keep running without it; open a new terminal to get it.

If your shell setup activates a virtual environment itself (direnv, mise, or your own startup files), that one wins. In zsh, the macOS default, the environment stays first on `PATH` even after your startup files rearrange `PATH`. In other shells it is still on `PATH`, but startup files that rebuild `PATH`, as macOS does for login shells, can put system directories ahead of it, so Loxel does not set `VIRTUAL_ENV` there; run the environment's `activate` script (for example `source .venv/bin/activate.fish`) to activate it fully.

To start terminals without it, turn off **Activate Python Environment** in **Settings > Terminal**.

---

## Node version

When a worktree pins a [Node version](/docs/languages/javascript#node-version), or you chose an installed one for it, new terminals in it start with that version's `node`, `npm` and `npx` first on `PATH`. If Loxel is using the `node` on your `PATH`, found or chosen, nothing changes. Loxel never adds `node_modules/.bin`, and never uses a version committed to the repository. Terminals already open keep what they started with; open a new terminal after changing the pin or your choice.

Your shell's startup runs after that, so it can still change which `node` you get. A version manager's hook in your startup files (nvm, fnm) switches `node` as it normally would, and startup files that rebuild `PATH`, as macOS does for login shells, can put system directories ahead of the worktree's version, including Homebrew's. If `node --version` differs from the status bar, run `which node` to see which one won, and `nvm use` or your version manager's equivalent to switch.

---

## Java JDK

When you [choose a JDK](/docs/languages/java#seeing-and-changing-the-jdk) for a worktree, new terminals in it start with `JAVA_HOME` set to that JDK and its `bin` first on `PATH`. Without a choice nothing changes, even when Loxel's Java features detected a JDK: your terminal keeps your own `JAVA_HOME` and `java`. A JDK inside the worktree reaches terminals only once you [trust the repository](/docs/repository-trust), and one committed to it never does. Terminals already open keep what they started with; open a new terminal after changing your choice.

Your shell's startup runs after that, so it can still change what you get. A `JAVA_HOME` exported in your startup files, for example `~/.zshenv`, or set by a version manager, replaces the chosen one. If `echo $JAVA_HOME` differs from the status bar, look there first. On macOS, a login shell's startup also moves system directories ahead of the JDK's `bin`, so `which java` prints `/usr/bin/java`. That launcher follows `JAVA_HOME`, so `java` still runs the chosen JDK, as long as `JAVA_HOME` holds.

---

## Right-to-left text

By default, Hebrew, Arabic and other right-to-left text shows in the order programs write it, so right-to-left words appear reversed, as in many terminals. To read it in its natural order, turn on **Bidirectional Text** in **Settings > Terminal**, or run **Terminal: Toggle Bidirectional Text** from the command palette (`Cmd+Shift+P`). It is off by default.

With it on, each line shows right-to-left words in reading order, mirrors brackets inside them, and keeps numbers and left-to-right words as they are. In a table drawn with box-drawing lines, each cell is ordered on its own, so cells never trade places. What you copy, search and paste is the text exactly as the program wrote it. Leave the setting off for programs that reorder right-to-left text themselves, such as Emacs.

---

## Theme and font

Terminal colors come from the theme of the current mode, which you choose in **Settings > Appearance > Color Themes**: its 16 ANSI colors, text, cursor and selection, on the theme's editor surface. Open terminals switch at once when you change themes or the mode switches between light and dark. To use other terminal colors, make a theme of your own and take its ANSI colors from an iTerm2, Windows Terminal or VS Code file. See [Themes](/docs/themes).

Terminals use the code font until you pick a terminal font of their own in **Settings > Appearance**, and open terminals switch to a new font at once. See [Fonts](/docs/editor#fonts).

---

## Injected environment variables

Every Loxel terminal starts with these environment variables already set:

| Variable            | Value                                                                      |
| ------------------- | -------------------------------------------------------------------------- |
| `LOXEL`             | `1`                                                                        |
| `LOXEL_SOCKET`      | Socket of the running Loxel server, which the `loxel` CLI connects to      |
| `LOXEL_WORKTREE`    | Path of the worktree this terminal belongs to; not set in Home's terminals |
| `LOXEL_WINDOW_ID`   | ID of the Loxel window (desktop app only)                                  |
| `LOXEL_TERMINAL_ID` | ID of this terminal                                                        |

`LOXEL=1` lets scripts detect they are running inside Loxel. `LOXEL_SOCKET` and `LOXEL_WORKTREE` are the more useful ones — they are consumed by the `loxel` CLI and by agents that want to know which worktree they're in. `LOXEL_TERMINAL_ID` lets a terminal an agent starts with `loxel terminal` say which terminal it came from.

---

## Coding agents

Claude Code, Codex and every other terminal agent run in Loxel terminals as they are. [Running Coding Agents](/docs/coding-agents) covers running one per task, notifications when an agent needs you, `Shift+Enter` for multi-line prompts, and the `loxel` skill.

---

## The `loxel` CLI

Every Loxel terminal has the `loxel` CLI, already connected to its window: `loxel src/app.ts` opens a file, `loxel https://example.com` a page in a browser panel, and `loxel terminal -- pnpm dev` a new terminal running a command. See [Loxel CLI](/docs/cli) for every command and flag, and [Terminals your agents start](/docs/cli#terminals-your-agents-start) for whether an agent's `loxel terminal` runs at once, asks you first or is refused.

---

## See also

- [Panel Layout](/docs/panel-layout) — docking, splitting, and moving terminal panels
- [Running Coding Agents](/docs/coding-agents) — an agent in every task, and notifications when one needs you
- [Loxel CLI](/docs/cli) — open files, pages and terminals from the command line
- [Environment Variables & Settings](/docs/reference-env-files-cli-settings) — environment variables and the Terminal settings
