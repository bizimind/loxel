---
title: Resource Monitor
description: See which project, worktree and tab is using your CPU, memory and disk, now or earlier today, go straight to it, freeze it for a while, or end what is running away.
section: "Agents"
order: 3
---

With many agents at work, each starting builds, tests and dev servers of its own, a slow computer doesn't tell you which of them is to blame. The Resource Monitor does. Press `Cmd+Alt+U`, click its button in the bar at the window's right edge, or run **Open Resource Monitor** from the command palette (`Cmd+Shift+P`). To keep it open while you work, click the panel icon at its top right: it becomes a [panel at the edge of the window](/docs/panel-layout#app-panels) that stays open as you switch worktrees.

It covers everything Loxel runs, in every project and window. Other apps aren't listed, but the bars at the bottom show your computer's total use and Loxel's share of it.

## Find what's heavy

**By Worktree** shows a tree: project, worktree, then its terminals and browser pages. What Loxel runs for the worktree, language servers and [other tools](#git-and-other-tools), is under **Loxel internals**. It's dimmed, so your own work stands out, but a high number stays bright. Every worktree and tab is listed, also those you haven't opened since Loxel started. Terminals show the same logo as their tab, and a process shows the logo of the tool it runs, so a `node` that runs Vite shows Vite's. Open a terminal to see everything running in it, down to the last process an agent started. The heaviest come first; click a column to sort by it, right-click **CPU**, **Memory** or **Disk** to sort by own use instead, or drag the line beside its name to resize it.

| Column        | What it shows                                                                                            |
| ------------- | -------------------------------------------------------------------------------------------------------- |
| **CPU**       | Use by the row and everything below it. 100% is one core, so a busy build can go well past that          |
| **Memory**    | Memory held by the row and everything below it, including what your computer compressed or moved to disk |
| **Disk**      | Data read and written per second by the row and everything below it. Hidden at first                     |
| **Linked to** | The tabs that share a language server or a browser process. Click one to go to it                        |

Right-click any column's name to pick which columns are shown. Your choice is remembered, and **Name** always stays. Point at a number under **Disk** to see how much is read and how much is written.

A process that started others has a second, smaller number: what it uses itself. In the bar behind the numbers, the strong color is its own use and the light color is everything below it. A mostly light bar means the load comes from something it started, including commands that have already ended. The bars compare each row with the heaviest one.

Agents run many commands that are over in a moment, too quickly to get a row. Their CPU use still counts toward whatever started them, so a runaway loop of short `git` commands shows up on its terminal. Point at a number under **CPU** to see how much came from commands that have ended.

A terminal you haven't used for a while says when it was last active, which helps to spot sessions you've forgotten. Right-click **Name** to sort by it.

**All Processes** lists every process on its own, with the worktree and tab it's in. The one that uses the most itself comes first, so you see at once which one is doing the work.

When a command starts many copies of itself, they share one row with a count, like `git ×608`.

Type in the filter to find a process by its name or command.

**Show** picks what is listed: terminals, language servers, Git and other tools, editors, browser pages, diffs, detached processes, Loxel itself and worktrees without tabs. Choose **Only Terminals** to see just your agents and what they run. Everything running in a terminal stays listed under it. Your choice is remembered, and the bars at the bottom always count everything. Editors and diffs are hidden at first, because they have no process of their own.

## Use the keyboard

The monitor opens with the cursor in the filter. Press `↓` to go to the rows, and `↑` on the first row to go back.

| Key               | Action                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------- |
| `↑` / `↓`         | Move between rows                                                                         |
| `Cmd+↑` / `Cmd+↓` | Jump to the first / last row of the same level                                            |
| `→`               | Open the row, or go to the first one below it                                             |
| `←`               | Close the row, or go to the one above it                                                  |
| `Space`           | Open or close the row                                                                     |
| `Enter`           | Go to the row's tab or worktree. A row that opens and isn't a tab opens or closes instead |
| `Shift+F10`       | Open the row's actions                                                                    |

Type the start of a name to jump to it. While you press keys, or point at the rows, they keep their places and only the numbers change.

## See what happened earlier

Was your computer slow an hour ago, or overnight? Switch from **Live** to **History**. The bars at the bottom become graphs of the last 24 hours, and the table shows what used the most in that time, including terminals and programs that have ended since.

Drag over a part of a graph to see only what ran then. **1 h**, **6 h** and **24 h** change how much the graphs show, and pointing at a graph shows the numbers at that moment.

- Each row has its average over the chosen time, and its **peak**: the most it used at once. A short spike hardly shows in the average, so right-click **CPU** or **Memory** to sort by peak.
- **Ended** marks what is no longer running, with the time it ended. Titles of terminals aren't kept, so an ended one is listed as **Terminal** with the names of its heaviest programs.
- **Short commands** are those that were over too quickly to be listed. A high number there often means that something ran commands in a loop.
- Striped parts of a graph weren't recorded, because your computer was asleep or Loxel wasn't running.

To make this possible, Loxel takes a quick measurement every 30 seconds, also while the monitor is closed. The history stays on your computer and is deleted after 24 hours. It has the names of programs, but never their command lines, and nothing about single browser pages. When you remove a worktree, its history goes with it.

You can turn the history off in **Settings > General**, or from the **…** menu beside the graphs. That also deletes what was recorded.

## Browser pages

Each browser tab is listed under its worktree, in every window and also for worktrees you aren't looking at. **Frozen** means that the page isn't running: Loxel paused it in the background, or hasn't loaded it yet. It continues or loads when you open its tab. A terminal says **Not running** if you haven't opened it yet or its shell has exited. A page that embeds other sites, like a video or a payment form, can be opened to see what those use.

Pages sometimes share a process, for example when they embed the same site. Its use can't be told apart by page, so it has a row of its own, such as **Shared by 2 pages**, and **Linked to** shows which pages they are. A page with nothing of its own shows a dash. When the pages are in different worktrees, you find the row under **Shared browser processes**.

Incognito tabs are listed as **Incognito**, without their title or address, and **Linked to** leaves them out.

## Go to it, freeze it, or stop it

Right-click a row, or press `Shift+F10` on it, for its actions. Every row has the same menu, and what doesn't apply to a row is grayed out:

- **Reveal** takes you to where the row is: its tab, or its worktree if it isn't in a tab. The monitor closes on the way, unless it is open as a panel.
- **Freeze** pauses a terminal with everything running in it, and **Resume** lets it continue where it was.
- **Copy Name** and **Copy Stats** copy the row's name, or its name with the numbers of the columns you see. **Copy Process ID** and **Copy Command** are for rows that are a single process.
- **Close** on a tab takes you to it and asks before closing it, so you can see what you're about to close. If a file has unsaved changes, you can save or discard them. Closing a terminal ends its shell with everything running in it. On a process, **Close** ends it and everything it started. A process is asked to exit first, and stopped if it's still running 3 seconds later.
- **Restart Language Server**, only on language servers, gives a worktree a fresh one.

Anything that closes or stops something asks you first.

## Freeze a terminal

When you need your computer for something else, you don't have to give up a long build or an agent's work. Right-click its terminal and choose **Freeze**: everything in it stops using the CPU at once, and picks up where it left off when you choose **Resume**.

The terminal's tab shows a snowflake while it's frozen, and the terminal itself has a **Resume** button. Until then it ignores typing.

- Freezing doesn't free memory. A frozen terminal keeps what it had.
- A program that was talking to a server, like an agent waiting for an answer, may find its connection closed and have to retry.
- [Detached processes](#detached-processes) keep running.
- A terminal stays frozen if you restart Loxel, or quit and keep your terminals. Closing its tab ends it like any other.

## Detached processes

Some processes outlive the terminal they were started in, like a dev server left behind after its agent finished. They're listed under **Detached**, with the worktree they came from, so you can end the ones you no longer need. Loxel can't always tell where such a process came from, so the list may miss some.

## Git and other tools

Loxel runs tools of its own for each worktree: Git for changes and history, a search tool, formatters when you save, and some linters. Each has one row under its worktree's **Loxel internals**, like `git`, with how often it ran in the last minute. Worktrees with nothing else running don't get a row for this: their runs are added up under **Loxel itself**. Point at the count of `git` to see which Git commands they were. This doesn't include what you or your agents run in a terminal, which is listed under that terminal.

Most of these finish in a fraction of a second. Their **CPU** still counts, but **Memory** and **Disk** only show the ones running at that moment. Some formatters and linters aren't listed separately yet and are counted under **Loxel itself**.

## Loxel itself

**Loxel itself** is the app, its server, and the processes that keep your terminals running across restarts. What the browser needs for all tabs together, such as drawing them, is counted here too, and so are tools that don't work for a single worktree.
