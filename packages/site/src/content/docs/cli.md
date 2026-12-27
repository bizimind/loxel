---
title: Loxel CLI
description: Open files, folders, URLs and terminals in Loxel from the command line, from you or from your agents.
section: "Agents"
order: 2
---

`loxel` puts things on screen from the command line. You use it to open a file without hunting for it; your agents use it to show you what they did: the file to review, the dev server they started, the PR they opened. It runs in every Loxel terminal, already connected to the window it belongs to.

```bash
loxel src/app.ts                                  # open a file
loxel ~/notes                                     # reveal a folder in the file tree
loxel https://example.com                         # open a URL in a browser panel
loxel terminal --split right -- pnpm dev          # run a command in a new split beside the active tab
loxel terminal --cwd ../other-worktree -- claude  # start an agent in another worktree
```

## Installing

Loxel ships the CLI and puts it on the `PATH` of every Loxel terminal, so there is nothing to install there, and it updates with the app. To use it in other terminals too, link it into a directory on your `PATH`:

```bash
mkdir -p ~/.local/bin && ln -sf /Applications/Loxel.app/Contents/Resources/bin/loxel ~/.local/bin/loxel
```

Each [release](https://github.com/bizimind/loxel/releases) also lists the CLI on its own for macOS. A downloaded copy doesn't update with the app, so the link above is the better choice when Loxel is installed. A directory your shell's startup files put first on `PATH` wins over the bundled CLI in Loxel terminals too, so remove an old copy of `loxel` from it, or link it as above.

---

## Usage

```
loxel [open flags] [--incognito] <file-path | folder-path | url>...
loxel --browser-use [open flags] [--incognito] <url>
loxel --browser-use [--worktree <path>] [--focus | --no-focus] --tab <tab>
loxel browser-use <page> <command> [args...]
loxel terminal [--cwd <dir>] [--title <name>] [open flags] [--] [command...]
loxel tabs --json [--worktree <path>]
loxel tabs move <tab> (--group <group> [--first] | --before <tab> | --after <tab>) [--worktree <path>]
loxel tabs focus <tab> [--worktree <path>]
loxel tabs close <tab>... [--worktree <path>]
loxel group merge <group> --into <group> [--worktree <path>]
loxel group maximize <tab | group> [--worktree <path>]
loxel group restore [--worktree <path>]
loxel --version

open flags: [--split left|right|up|down | --replace] [--group <tab>] [--worktree <path>] [--focus | --no-focus]
```

| Invocation                                  | Behavior                                                  |
| ------------------------------------------- | --------------------------------------------------------- |
| `loxel`                                     | Launch Loxel if not running, or focus the existing window |
| `loxel src/app.ts`                          | Open a file in an editor (see below)                      |
| `loxel ~/notes`                             | Reveal a folder in the file tree (see below)              |
| `loxel https://...`                         | Open a URL in Loxel's browser panel                       |
| `loxel docs/*.md`                           | Open every file the shell expands the pattern to          |
| `loxel terminal`                            | Open a terminal panel in the current directory            |
| `loxel terminal -- claude "Fix the CI"`     | Open a terminal and run a command in it (see below)       |
| `loxel --split right src/app.ts`            | Open a file in a new split beside the active tab          |
| `loxel terminal --group server`             | Open a terminal in the same group as the `server` tab     |
| `loxel --no-focus src/app.ts`               | Open a file in the background, leaving your view as it is |
| `loxel --worktree ../other https://...`     | Open a URL in another worktree                            |
| `loxel --incognito https://...`             | Open a URL in an incognito tab                            |
| `loxel --browser-use http://localhost:5173` | Ask to control a new tab and print its page id            |
| `loxel browser-use "$page" snapshot`        | Show the elements of a page you control                   |
| `loxel tabs --json`                         | List the tabs open in the current worktree                |
| `loxel tabs close "$tab"`                   | Close a tab by its id (see below)                         |
| `loxel group maximize "$group"`             | Fill the editor area with one group (see below)           |

---

## Finding Loxel

`loxel` talks to Loxel through a socket in Loxel's state directory, `~/.local/state/loxel/loxel/run/cli.sock` (`loxel-dev` instead of `loxel` in dev mode). Only your own user account can open it, so other accounts on the same Mac can't use it to drive your Loxel; if the Loxel it finds runs as another user, or the socket's folder is open to other accounts, `loxel` says so and doesn't use it.

Inside a Loxel terminal, `loxel` connects to the socket in `LOXEL_SOCKET`, the one of the Loxel that terminal belongs to. While that Loxel restarts or installs an update, `loxel` waits for it to come back. If you quit Loxel and kept your terminals, `loxel` in one of them waits a few seconds, then launches Loxel in the background, and your file opens once Loxel is ready. Elsewhere it looks for a running Loxel on its socket, the regular one first, then dev mode's, and, when the open takes focus (see [Focus](#focus)), brings Loxel to the front. If no Loxel is found, Loxel launches and the CLI waits up to 15 seconds for it to become ready.

If Loxel can't set up its socket when it starts, a notification under the bell names the socket and the reason. Loxel itself works as usual, but `loxel` can't reach it until it restarts.

### Agents in a sandbox

An agent that runs its commands in a sandbox can use `loxel` only if the sandbox lets it connect to Loxel's socket. When it can't, `loxel` prints `Loxel's socket <path> is outside this sandbox: allow it in the sandbox's settings`. Add that path to the Unix sockets the sandbox allows: in Claude Code, for example, to `sandbox.network.allowUnixSockets` in its settings.

---

## Files and folders

`loxel <path>` goes to the window you are working in: the window of the Loxel terminal it runs in, or else the most recently focused Loxel window. A background open for a worktree whose tabs are in another window goes to that window instead. Other windows are left alone. A file or folder inside one of your projects' worktrees opens in that worktree, switching to it if needed when the open takes focus (a folder is revealed in the file tree). Anything else opens in the [Others section](/docs/editor#other-folders) of that window's active worktree, so files don't need to be inside a git repository. To use a different worktree, see [Choosing the worktree](#choosing-the-worktree). If Loxel is still starting, the CLI prints `waiting for a Loxel window...` and waits up to 30 seconds for a window to connect; if no window is open at all, see [When no window is open](#when-no-window-is-open). Files and folders opened from Finder take the same path (see [Opening files from Finder](/docs/editor#opening-files-from-finder)).

---

## URLs

`loxel <url>` opens in the worktree that contains the current directory. Inside a Loxel terminal, it falls back to `LOXEL_WORKTREE` when the current directory isn't in a git repository, and in a Home terminal, which has none, the page opens in what that terminal's window shows; otherwise that URL errors. It goes to the windows showing that worktree: layout flags and focus apply only in the window you are working in, and other windows showing it get the page as a background tab. If no window shows it, the page opens there in the window you are working in, switching to the worktree when the open takes focus. See [Browser](/docs/browser) for what you can do with the page once it's open.

`--incognito` opens the URLs in [incognito tabs](/docs/browser#incognito-tabs), and takes only URLs. An incognito page opens only in the window you are working in, never in other windows showing the worktree, and only while a Loxel window is open: with none, the command fails instead of waiting for the next window, so the address is never saved.

---

## Browser control

`loxel --browser-use <url>` asks you for control of a new browser tab on `<url>`, for an agent or a browser automation tool to drive (see [Browser](/docs/browser#letting-an-agent-control-a-tab)). The tab opens as `loxel <url>` would, with the same flags, and its bar asks you. The command waits for your answer. On **Allow**, it prints the page's id on its own line and exits 0. On **Deny**, it prints why and exits 1. A request nobody answers is withdrawn after 5 minutes. `--tab <tab>` asks for a tab that is already open, matched by its title or address as `--group` matches tabs. A request needs an open Loxel window: with none, it fails instead of waiting for the next window. Control asked for from a Loxel terminal ends when that terminal closes.

The page id names the page and is the key to it: every `loxel browser-use` command takes it first, from any terminal, so keep it out of logs and commits. It works until control of the page ends.

### Driving a page with `loxel browser-use`

`loxel browser-use <page> <command>` drives a page you control without installing a browser automation tool:

```sh
page=$(loxel --browser-use http://localhost:5173)
loxel browser-use "$page" snapshot   # the page's elements, each with a ref such as e12
loxel browser-use "$page" click e12
loxel browser-use "$page" fill e7 "hello"
loxel browser-use "$page" screenshot # saves a PNG and prints its path
```

Run `loxel browser-use` alone for the list of commands, with their arguments. A command's arguments are passed as typed; put `--` before one that starts with a dash and should not be read as a flag. `screenshot [--full] [<file>]` saves the visible page, or with `--full` the whole page, to `<file>`, or else to a new file in the temporary folder, and prints the path. A command that fails prints why and exits 1. Once control ends (`loxel browser-use <page> stop`, you end it in Loxel, or the terminal that asked closes), commands say the page is no longer controlled, and you ask again with `loxel --browser-use`.

`new-tab [<url>]` opens a page in a new tab next to this one, under the same control, and prints its id. `pages` lists the page and the pages it opened, with their ids. `close` closes the page's tab.

### Using your own browser automation tool

`loxel browser-use <page> endpoint` prints a Chrome DevTools Protocol address for the page and the pages it opened, for a tool of your own; `--ws` prints the WebSocket form instead, for tools that only take that, such as older Puppeteer.

```sh
playwright-cli attach --cdp="$(loxel browser-use "$page" endpoint)"
```

Pass the address to the tool's CDP option: Playwright MCP's `--cdp-endpoint`, chrome-devtools-mcp's `--browserUrl`, agent-browser's `--cdp`, Playwright's `connectOverCDP()` or Puppeteer's `connect({ browserURL })`. The address holds a secret too: anything that has it can use the pages while no other tool is connected, so keep it out of logs and commits.

---

## Several targets

`loxel` takes any number of files, folders and URLs, so shell patterns work: `loxel docs/*.md`. They open in the order given, each taking focus in turn when the open takes focus. A target that can't be opened prints an error naming it and the others still open; the command then exits with status 1. A command with a URL opens its files in the URL's worktree too. A command of only files opens each one as usual, in its own worktree.

---

## Choosing the worktree

`--worktree <path>` opens every target of the command in the worktree containing `<path>`, even a file that belongs to another worktree, instead of working it out from the target or the current directory. `<path>` is relative to the current directory, and the worktree must belong to one of your projects. `loxel terminal --worktree <path>` also starts the shell there, unless `--cwd` says otherwise. Folders ignore it, with a warning: they are revealed in the worktree that holds them, or else in your active worktree's Others section.

---

## Terminals

`loxel terminal` opens a new terminal panel in the same window as a file would: the window of the Loxel terminal it runs in, or else the most recently focused window. The shell starts in the current directory, or in `--cwd <dir>`. A directory inside one of your worktrees opens the panel in that worktree, switching to it if needed when the open takes focus; any other directory gets a panel in the window's active worktree, or in Home when the window shows none. `--title <name>` names the tab.

Everything after the flags (or after `--`) is a command typed into the shell once it starts, exactly as if you had entered it: your login shell, aliases and history all apply, and the shell stays open after the command exits. A single argument is a shell command line (`loxel terminal 'cd src && make'`); several arguments are passed as one command with each argument quoted where needed, so `loxel terminal -- claude "Fix the failing tests"` types `claude 'Fix the failing tests'` and an alias for `claude` still applies. Put `--` before commands that have flags of their own.

The CLI returns once the shell is running; it does not wait for the command. The command runs right away, even if you never look at the new tab, and if the shell can't be started the CLI exits with an error instead. The command is typed before your shell finishes starting, so a startup script that reads from the terminal would consume it. Since `terminal` is a subcommand, open a file or folder of that name as `loxel ./terminal`.

### Terminals your agents start

When a coding agent runs `loxel terminal` (Loxel recognizes agents as described in [Focus](#focus)), the **When an Agent Starts a Terminal** setting in **Settings > Terminal** decides what happens:

- **Run** (the default): the terminal starts at once, like one you start yourself.
- **Ask**: nothing starts yet. A prompt in the window names the agent, the worktree and the command, and the folder the shell starts in when that isn't the worktree, with **Run**, **Always in this worktree** and **Don't run**. **Always in this worktree** runs this terminal, the ones already waiting for that worktree, and every later one an agent starts there, without asking; **Settings > Terminal** lists those worktrees, and **Clear** makes Loxel ask in them again. The agent isn't kept waiting: `loxel` prints that Loxel is asking you, and exits with status 3. If no window is open, the next window you open asks. A terminal that runs after you answer opens beside your active tab rather than replacing it, even if the agent asked to replace a tab. Requests still waiting when Loxel quits or restarts are dropped, and the agent has to ask again.
- **Never**: `loxel` prints that the setting blocks it and exits with status 1.

Your own `loxel terminal` commands always run, whatever the setting. Opening files, folders and URLs isn't affected either.

Every terminal an agent started says so in its tab's tooltip: which agent, and, when the agent ran in a Loxel terminal, which terminal and worktree it came from.

This setting keeps agents polite; it isn't a security boundary. It applies to agents that run `loxel terminal` as Loxel recognizes them, and any program running as you can start a shell without asking Loxel. If your agents run their commands in a sandbox and you let it reach Loxel's socket (see [Agents in a sandbox](#agents-in-a-sandbox)), **Never** (or **Ask**) keeps an agent's `loxel terminal` from starting a shell outside that sandbox; an agent set on getting out could still hide what it is, so where the sandbox must hold, don't let it reach the socket at all.

---

## Listing tabs

`loxel tabs --json` prints the tabs open in the worktree that contains the current directory (outside a git repository, a Loxel terminal's own worktree). `--worktree <path>` lists another worktree of your projects, even one no window is showing. An agent can use it to see what is already open, or to keep track of the terminals it started in other worktrees.

```json
{
  "worktree": "/Users/me/app/.worktrees/fix-login",
  "link": "loxel://open/worktree/0f8fad5b-…",
  "windowId": "0b6e8c1e-41a3-4f0c-9d6c-1b0c6b4a2f10",
  "shown": true,
  "maximized": null,
  "layout": {
    "arrange": "left-to-right",
    "children": [
      { "group": "g7f3a" },
      { "arrange": "top-to-bottom", "children": [{ "group": "g04c9" }, { "group": "gb21e" }] }
    ]
  },
  "tabs": [
    {
      "id": "terminal-5f0c…",
      "link": "loxel://open/worktree/0f8fad5b-…/tab/terminal-5f0c…",
      "type": "terminal",
      "title": "claude",
      "active": true,
      "visible": true,
      "group": "gb21e",
      "running": true,
      "unread": false
    }
  ]
}
```

### How the tabs are arranged

`layout` shows how the groups of the editor area are arranged. It is a group, or `children` that sit `left-to-right` or `top-to-bottom`, in that order, and a child can be split again. Above, `g7f3a` is on the left, with `g04c9` over `gb21e` to its right. It is `null` when there are no groups. Floating groups are listed in `floating` instead, when there are any. A group with no tabs in the list is empty or holds only incognito tabs.

A group keeps its id until it closes: moving tabs, switching worktrees, reloading and restarting Loxel don't change it. Ids are unique within a worktree's layout, not across worktrees.

`shown` is `true` while the window shows this worktree. `maximized` is the group filling the editor area while it is [maximized](/docs/panel-layout#center), or `null`; the other groups are hidden behind it.

### The tabs

Tabs are listed group by group, in the order of the tab bar.

| Field      | On                                 | Meaning                                                                                                                                                                                                                 |
| ---------- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`       | Every tab                          | Identifies the tab in its worktree. It stays the same when you move the tab, switch worktrees or reload. Don't rely on what's in it                                                                                     |
| `link`     | Every tab, and the worktree itself | Takes you there when you click it in a page in a browser panel (see [Links to your tasks and tabs](/docs/browser#links-to-your-tasks-and-tabs)). Left out when the project's worktree metadata is off                   |
| `type`     | Every tab                          | `terminal`, `browser`, `code-editor`, `markdown-editor`, `drawing`, `media`, `diff` or `database`; new types may appear                                                                                                 |
| `source`   | Diffs and code editors             | What the tab shows. A `diff`: `git` changes, a `patch` from a Markdown file, or two `files` compared. A `code-editor`: a `file`, or `virtual` text that isn't a file, such as a library's source from a language server |
| `title`    | Every tab                          | The title on the tab                                                                                                                                                                                                    |
| `active`   | Every tab                          | `true` for the worktree's active tab                                                                                                                                                                                    |
| `visible`  | Every tab                          | `true` for the tab in front in its group                                                                                                                                                                                |
| `group`    | Every tab                          | The group (split) the tab is in now, as `layout` names it                                                                                                                                                               |
| `filePath` | Tabs showing a file                | The file's absolute path                                                                                                                                                                                                |
| `url`      | Browser tabs                       | The page's address                                                                                                                                                                                                      |
| `running`  | Terminals                          | Whether the terminal's shell is running. The shell stays open after a command exits, so this isn't the command's status                                                                                                 |
| `unread`   | Terminals and browsers             | Whether the tab has a [notification](/docs/coding-agents#notifications) you haven't seen                                                                                                                                |

The answer comes from a Loxel window, so it is what the window has at that moment. Each window keeps its own tabs for a worktree. The command asks the window of the Loxel terminal it runs in, or, outside Loxel or when that window is closed, the window you are working in. If that window has no tabs for the worktree and another one does, it asks the other one. `windowId` says which window answered. In a worktree the window isn't showing, a page keeps the title and address it had when you left.

What `loxel` opens in the background in a worktree you aren't looking at is listed right away, like any other tab. It is there when you go to the worktree, even if you reload or close the window first, or quit Loxel and keep your terminals. Incognito tabs are never listed.

`loxel tabs` never launches Loxel or opens a window: if Loxel isn't running, or no window is open, the command fails. Since `tabs` is a subcommand, open a file or folder of that name as `loxel ./tabs`.

---

## Moving, focusing and closing tabs

These commands change the tabs that `loxel tabs --json` lists, so you can tell an agent to tidy up your tabs. They name tabs and groups by the `id` and `group` in that list, and act on the same window and worktree, with the same `--worktree <path>`.

| Command                                    | What it does                                                                                      |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| `loxel tabs move <tab> --group <group>`    | Moves the tab to the end of a group, or to its start with `--first`                               |
| `loxel tabs move <tab> --before <tab>`     | Moves the tab right before another tab, in that tab's group. `--after <tab>` moves it right after |
| `loxel tabs focus <tab>`                   | Shows the tab and gives it the keyboard, switching the window to its worktree if needed           |
| `loxel tabs close <tab>...`                | Closes one or more tabs, once you agree                                                           |
| `loxel group merge <group> --into <group>` | Moves all of a group's tabs to the end of another group                                           |
| `loxel group maximize <tab \| group>`      | [Maximizes](/docs/panel-layout#center) a group, bringing the tab to its front if you name one     |
| `loxel group restore`                      | Brings back the groups behind a maximized one                                                     |

```sh
# Close every diff in this worktree
loxel tabs --json | jq -r '.tabs[] | select(.type == "diff") | .id' | xargs loxel tabs close
```

Apart from `close`, they print nothing when they succeed. An unknown tab or group, or anything else Loxel can't do, is an error and exits with status 1.

**Closing asks you first.** A dialog in Loxel lists the tabs, and nothing closes until you click **Close**. If any has unsaved changes, you choose **Save and Close**, **Discard and Close** or **Cancel** instead. Closing a terminal ends anything running in it. The command doesn't wait for you: it prints that Loxel is asking you, and exits with status 3. A closed tab can be reopened like any other.

**Only `focus` takes you somewhere.** The other commands never switch your worktree, and leave the tab you are on active with your cursor in it. If a command closes that tab or hides it behind a maximized group, no other tab gets the keyboard until you click, so nothing you type ends up in the wrong terminal. Run outside a Loxel terminal, `focus` also brings Loxel to the front.

**Worktrees you aren't looking at.** You can move, merge and close tabs there, and you see the result when you go there. Only the worktree on screen can have a maximized group, so `maximize` fails for another one.

You can also name a tab as `<group>/<id>`, which finds it only while it is in that group. Since `group` is a subcommand, open a file or folder of that name as `loxel ./group`.

---

## Layout flags

By default a file, URL or terminal opens as a new tab in the group of the active tab. Layout flags choose another spot, in the layout of the worktree the panel opens in:

- `--split left|right|up|down` opens the panel in a new split on that side of the active tab, like the split shortcuts in [Panel Layout](/docs/panel-layout#rearranging-panels). Several targets share one new split, as tabs.
- `--replace` puts the panel in the active tab's place and closes that tab. It can't be combined with `--split`, and takes a single target.
- `--group <tab>` opens the panel in the group holding another tab instead of the active one: a file open in a tab (`--group src/app.ts`, relative to the current directory) or a tab's title as shown on the tab (`--group "Terminal 2"`, or a name you gave with `--title`). If several tabs have that title, the active one wins, then one that is visible in its group. With `--split` the new split goes beside that tab, and with `--replace` that tab is the one replaced. If no open tab matches, the panel opens next to the active tab and Loxel shows a message.

If the file is already open, its tab moves to the requested spot instead of opening a second copy. Without layout flags, an open file's tab is just focused where it is. Folders are revealed in the file tree, so layout flags don't apply to them: the folder still opens, and the CLI prints a warning. For `loxel <path>` the flags can go before or after the path, and a path that starts with `-` goes after `--`. For `loxel terminal` they go before the command.

---

## Focus

With focus, an open shows you what it opened: Loxel comes to the front when you run `loxel` outside it, the window switches to the worktree the panel belongs to, and the new tab becomes the active one. Without focus, your view stays as it is: Loxel is not brought to the front (only launched if it isn't running), the window stays on its worktree, and the panel is added as a background tab, or as a new split that doesn't take the cursor. Replacing the tab you are on with `--replace` still shows its replacement in its place. A panel for another worktree is waiting there when you next switch to it, and a terminal's command starts running right away, even though you haven't looked at it yet. An already-open file isn't activated, though layout flags still move its tab. A folder can only be revealed with focus, so without it nothing opens and the CLI prints a warning.

`--focus` and `--no-focus` choose explicitly (they can't be combined). Without either, the default depends on who runs the command: you get focus, and a coding agent doesn't, so an agent's opens never pull you away from what you are doing. The CLI recognizes coding agents by the environment variables they set for the commands they run: `CLAUDECODE` (Claude Code), `CODEX_SANDBOX`, `CODEX_CI` or `CODEX_THREAD_ID` (Codex), `GEMINI_CLI` (Gemini CLI), `CURSOR_AGENT` (Cursor), `OPENCODE_CLIENT` (opencode), `AUGMENT_AGENT` (Augment), `ANTIGRAVITY_AGENT` (Antigravity), `CLAUDE_CODE`, and the cross-agent `AI_AGENT`.

---

## When no window is open

On macOS, Loxel keeps running after you close its last window, and agents keep working in its terminals. What `loxel` opens then isn't lost: it waits for the next Loxel window, and the CLI prints `loxel: no Loxel window is open; this will open in the next window to connect` and succeeds. A `loxel terminal` command starts running right away, without its panel.

When you open a window (click Loxel in the Dock, for example), everything that waited opens in it, in the order it was asked for, each in its worktree without switching the window there, and a notification for each worktree says what opened while you were away, such as **2 terminals and a file opened while you were away**. Click the notification to go there. They are there when you go to their worktree, even if the window reloads or closes first. Up to 100 opens can wait for a window, also through a restart of Loxel. Files and pages wait for at most 3 days, terminals for as long as they run. A folder doesn't wait: `loxel <folder>` reveals it in an open window, so with none it fails right away with **No Loxel window is open to show the folder in**. A terminal still has to be running to open: one that ended in the meantime, for example because you quit Loxel and ended its terminals, is dropped.

When `loxel` brings Loxel to the front, or launches it, it waits for the window that comes up instead, as long as 30 seconds, so your own opens show up the moment the window does.

---

## Examples

Start an agent in a fresh worktree right after creating it:

```bash
wt add feat/retry-uploads
loxel terminal --cwd .worktrees/feat/retry-uploads --title claude -- claude "Add retries to the upload client"
```

Keep a dev server and its tests side by side:

```bash
loxel terminal --title dev --split down -- pnpm dev
loxel terminal --group dev --split right -- pnpm test --watch
```

---

## See also

- [Running Coding Agents](/docs/coding-agents#teach-your-agent-about-loxel) — install the skill that teaches your agent to use `loxel`
- [Terminals](/docs/terminals#injected-environment-variables) — the variables every Loxel terminal starts with
