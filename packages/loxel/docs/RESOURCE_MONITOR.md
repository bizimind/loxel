# Resource Monitor

How the Resource Monitor finds the processes Loxel runs, measures them, says what each works for, keeps a history of it, and ends or freezes them. What it offers users is in the site's [Resource Monitor page](../../site/src/content/docs/resource-monitor.md).

## Data flow

The server samples only when a window asks (`GET /api/resource-usage`), and a window asks only while the monitor is mounted, in its dialog or its app panel ([use-resource-usage.ts](../src/queries/use-resource-usage.ts)), so a closed monitor costs nothing, except for [counting tool runs](#tools-loxel-runs) and one sample every 30 seconds for the [history](#history), which the user can turn off. The server reports each process's own use and its owner ([resource-usage-model.ts](../src/api/resource-usage-model.ts)); the window adds up totals and names projects, worktrees and tabs, which only it knows ([resource-tree.ts](../src/lib/resource-tree.ts), pure and tested without a window).

`ResourceMonitor` in [resource-monitor.ts](../src/server/resource-monitor/resource-monitor.ts) keeps the last sample. CPU and disk use are what a process's counters grew by between two samples (`perSecond` in [process-counters.ts](../src/server/resource-monitor/process-counters.ts)), so the first one has none (`null`, shown as "…"), and one older than `MAX_SAMPLE_GAP_MS` is not compared with. That is longer than the time between two samples of the history, which would have no rates otherwise. Windows asking close together share a sample.

## Whose a process is

The server knows some processes by number: the app, itself, the terminal hosts, each terminal's shell and each language server (`MonitoredProcesses`), and the [tools](#tools-loxel-runs) running right now. `processesBelow` in [process-owners.ts](../src/server/resource-monitor/process-owners.ts) gives every other process to the closest of these above it. So each process counts once, a shell belongs to its terminal rather than to the terminal host above it, and a language server to its worktree rather than to the server that started it.

A tab that uses a language server is linked to its row, never charged for it: the server is shared by the worktree's tabs, and Loxel cannot tell which one keeps it busy. The link comes from the languages the client declares (`getLanguageServerInfo` in [lsp-client.ts](../src/lib/lsp-client.ts)).

**Browser pages** run below the app, so the server counts their processes for it. Only Electron's main process knows which page a process belongs to. Each window tells main which tab a page is in when the page loads, and its favicon when that changes (`setBrowserPagePlace`), and a window with the monitor open asks for the pages of all windows with each sample ([browser-page-processes.ts](../src/electron/browser-page-processes.ts)). The window then moves these processes from the app's row to the pages' rows (`browserPageNodes` in [resource-tree.ts](../src/lib/resource-tree.ts)). It only takes processes the server listed for the app, so nothing else can be taken for a page, and a process still counts once.

- A page has a process of its own, and one for each other site it embeds, listed below it.
- Pages can share a process, mostly that of a site they all embed. How much each of them uses is not known, so it is not split: the process gets a row of its own, linked to its pages as a language server is to its tabs. If the pages are in different worktrees, the row is under **Shared browser processes**.
- Main sends no title, address, favicon or tab for an incognito page. Its row says "Incognito", and reveals only its worktree.
- Only loaded pages have processes. The tabs of the others come from the [saved layouts](#tabs-that-have-not-started). Service workers, DevTools and windows that a page opened stay with the app, unless they run in a page's process.
- In a normal browser there is no main process to ask, and so there are no pages.

### Tabs that have not started

A terminal or page starts when its worktree is first shown, so what is running does not tell which tabs there are. `useMonitorTabs` in [use-resource-usage.ts](../src/queries/use-resource-usage.ts) therefore reads the tabs of Home and of every worktree, in every open window. Each window reads its own from its layouts (`allWindowTabs` in [window-tabs.ts](../src/lib/window-tabs.ts)). Another window is asked once for all of them (`POST /api/resource-usage/tabs`, which sends it an `all_tabs_request`): asking `GET /api/tabs` for each worktree would run Git commands for every one of them.

A tab without a running terminal or loaded page gets a row without numbers (`pendingNode`). Such a page is shown as frozen, like one that Loxel froze in the background (`isFrozen`), since both continue when the user opens them. A loaded page whose process is not known, since it crashed or just started, has no such mark. A terminal says "Not running" instead: a frozen terminal is one the user can resume, and the shell of one without a process may also have exited. Worktrees without any tabs are listed too, as a group of their own that can be hidden (`emptyWorktrees`).

**Detached processes** were started in a terminal and are no longer below its shell. They are known two ways: the monitor remembers the terminal it saw each process in, and a process it never saw there is looked up by the `LOXEL_*` variables in its environment. Both are limits by design:

- The environment must name this Loxel's CLI socket. An app and a dev or demo Loxel run side by side, and what runs in one's terminals is not detached from the other's. (A Loxel started in a terminal is itself below that terminal's shell, like any program, and ends with it.)
- macOS hides the environment of its own programs (`/bin/zsh`, `/usr/bin/python3`), so one of those that detached before the monitor was first opened is not listed.

Environments hold secrets: `readTerminalMarkers` keeps the marker only, and nothing else of them is stored, logged or sent.

## Tools Loxel runs

Git, ripgrep, formatters and linters mostly end within a fraction of a second, before a sample can see them. So [tool-runs.ts](../src/server/tool-runs.ts) counts them where they are started: `runGit` reports each git command, and other places wrap the process they start in `trackTool`.

This also works while the monitor is closed, since "runs in the last minute" needs the last minute. It keeps a few numbers per tool, git subcommand and worktree, in memory only, and drops them once the tool has not run for a minute. It records the tool's name, git's subcommand and the worktree, never arguments or other paths. The directory a tool works in is turned into its worktree right away (`findWorktreesWith`). A tool that works for no known worktree is listed under Loxel itself. So are its runs in worktrees with nothing else running, added up in one row (`toolNodes` in [resource-tree.ts](../src/lib/resource-tree.ts)): Loxel checks the Git status of every worktree, and dozens of idle ones would hide those in use.

A tool that is running when a sample is taken is a process with an owner like any other, which moves it and everything below it from the server to its worktree. The CPU time of a run is known when it ends, and counts in its row for the sample interval it ended in, less what the last sample already had of it (`unshownCpuSeconds`). The system adds the same time to the server's [finished commands](#finished-commands), so exactly that much is taken off there. A sample must agree with the system on which runs have ended, although their end is reported a little later: it also looks for the processes of running tools when it reads the counters, and waits for the report of those that are gone. If a run starts and ends while the counters are read, the server's finished commands are left out of that sample. Memory and disk use are only known for running processes.

Git commands run with `Bun.$` or `spawnSync`, such as cloning a project, are not counted, and neither are a few linters and version checks. To add a tool, wrap its `Bun.spawn` in `trackTool`. The name must be fixed or a program's name, not a path.

## Measuring

[process-reader.ts](../src/server/resource-monitor/process-reader.ts) lists every process, then reads what costs more for Loxel's processes only.

- **On macOS** the list, the command lines and the environments come from `sysctl` ([macos-processes.ts](../src/server/macos-processes.ts)), because `ps -A` takes about 200 ms of CPU on a computer with 900 processes. The system refuses the command line and environment of another user's process, such as `sudo`, so those are read with `ps`, which is allowed to. If the list itself does not look as expected, all of it comes from `ps`.
- **On Linux** the list comes from `ps`, and the rest from `/proc`.
- **Start times** must be the ones `ps` prints, in whole seconds, since [process-tree.ts](../src/lib/process-tree.ts) compares them before a process is ended or frozen. `sysctl` returns the same record of the system that `ps` prints them from.

- **Memory** is what only that process holds, with what is compressed or swapped out. An idle process is mostly swapped out, so its resident size says little. On macOS it is the footprint Activity Monitor shows, from `proc_pid_rusage` through `bun:ffi` ([macos-rusage.ts](../src/server/resource-monitor/macos-rusage.ts)); on Linux, `RssAnon` plus `VmSwap`.
- **CPU** comes from the same `proc_pid_rusage` call on macOS, from `ps` for another user's process, and from `/proc/<pid>/stat` on Linux, whose `ps` rounds to seconds. macOS counts it in ticks, whose length differs between Apple Silicon and Intel (`hw.tbfrequency`).
- **Finished commands** are those that ended since the last sample, most of them too short to be listed. Their CPU time is reported apart (`finishedCpuPercent`) and counts in the total of the process that started them, not in its own use. See [below](#finished-commands).
- **Disk** is the data read from and written to the disk, not what the cache answers: from the same `proc_pid_rusage` call on macOS, and `/proc/<pid>/io` on Linux. Linux adds the use of an ended process to its parent, like its CPU time, and it is corrected in the same way. What a process does between its last sample and its end counts for its parent on Linux, and is not seen on macOS.
- **Last active** is the later of the terminal device's modification and access times, which also covers terminals older than the server.

### Finished commands

When a parent collects an ended child, the system adds the child's CPU time, with that of the child's own finished children, to a counter of the parent. That counter covers commands no sample saw. It also gets the whole time of a child that was sampled, however long it ran, so what the last sample had of it is taken off first (`withEnded`). The parent is the real one, whoever owns it: a closed terminal's shell is not counted again for its terminal host. `withoutFinished` is the one place where time is taken off, also for children whose time is reported in another way.

Where the time cannot be told exactly, too little is counted rather than too much:

- **Ended but not collected yet** (a zombie). Its time has not reached the parent, so the last sample's counters are kept until it does.
- **Collected during a sample.** Its parent may have been read before or after getting the time, so `readTogether` reads all counters again until no process went away meanwhile.
- **A parent that ends before its child.** The child's time then goes to the system's first process, or on Linux to a process above that takes in orphans, as in a container. If both end between two samples, it is taken off the process above them all the same (on Linux, off every one above), and that sample shows less for them.
- **A process that ignores the end of its children** (`discardsChildren`). Linux adds nothing, and macOS adds the time twice, so it is left out. One that itself starts and ends between two samples cannot be recognized, and its children count twice on macOS.
- **`exec`** sets the counter back to zero on macOS, so that sample shows less.
- **Another user's process**, such as `sudo`, cannot be read on macOS. When it ends, its parent's finished commands are not known for that sample.

## History

`ResourceHistory` in [resource-history.ts](../src/server/resource-monitor/resource-history.ts) has the monitor take a sample every `HISTORY_SAMPLE_MS`, also while no window has it open, and keeps `HISTORY_KEPT_MS` of them. Both, and the slot length, are in [resource-history-model.ts](../src/api/resource-history-model.ts). The `resourceHistory` setting turns it off, which deletes the file.

**What is kept.** It is the only record of activity over time that Loxel writes, so it holds as little as answers "what was it?": numbers for each project, worktree, terminal, language server and tool, and the heaviest programs of each terminal by name. Never written are:

- Command lines, arguments and environments.
- Titles of terminals, since many shells put the running command in them. A terminal that is still open gets its title from its tab when the history is shown, and an ended one is described by its programs.
- Anything about a single process of the app. The server cannot tell which of them run browser pages, or incognito ones, so all of the app is one number.
- What a process calls itself, unless that is one plain word and the name of its program's file is cut, a version number or not known (`programName` in [history-sample.ts](../src/server/resource-monitor/history-sample.ts)). A process can write anything there, its arguments included. On Linux that goes for the name `ps` prints too, so the file's name comes from `/proc/<pid>/exe`.

**Averages and peaks.** `HistoryAccumulator` adds up the monitor's samples until the next tick. An open monitor samples every few seconds, and the peaks of such short samples would not compare with those of the time it was closed. A peak is thus the highest average over about 30 seconds. An average is over the recorded time of the chosen stretch, whether or not the row ran in all of it, so that rows add up to their worktree. Peaks do not add up, so worktrees and projects have rows of their own for them, and show none while a part of them is hidden.

**Finished commands** of a terminal are kept apart from the process that started them (`FINISHED_COMMANDS`, shown as **Short commands**), so that a loop of short commands does not look like a busy shell.

**Storage.** [history-db.ts](../src/server/resource-monitor/history-db.ts) keeps `resource-history.db` in the state directory. `points` has one row per sample, for the graphs. `entities` has what the numbers are about, and when each was last seen, which is when it ended if the last sample does not have it. `uses` has one row for each slot of `HISTORY_SLOT_MS` and entity, updated with every sample, so that a crash loses one sample at most and a day stays at a few MB. There are no migrations: a file of another `SCHEMA_VERSION` starts empty. Old slots are deleted when a new one starts, and the oldest ones earlier if the file passes `MAX_BYTES`. A worktree's rows go when it is removed, or when its project is opened next if no server was watching. A renamed worktree keeps its rows under the new path. What still runs of it afterwards, such as a process left behind, is counted without the worktree's path.

**Gaps.** Each point says how much time it covers, and what no point covers is hatched in the graphs: the computer slept, Loxel was not running, or the history was off.

The window builds the table's rows in [resource-history-tree.ts](../src/lib/resource-history-tree.ts), in the shape of the live tree, with the average as `total` and a `peak`. It groups and marks internal rows the same way (`placeInternals`, `withPlaces`), and its rows can be revealed and copied, but not closed or frozen. The graphs are drawn by [HistoryGraphs.tsx](../src/components/resource-monitor/HistoryGraphs.tsx) from the columns of [history-graph.ts](../src/lib/history-graph.ts). A selection covers whole slots.

## Stopping things

- **Close** on a process posts to `/api/resource-usage/end`. The server takes only processes the last sample listed as a terminal's or detached, never Loxel's own nor one Loxel runs below, each named by its number and start time, since an ended process's number can be reused. `endProcessTrees` in [kill-process-tree.ts](../src/server/kill-process-tree.ts) sends SIGTERM to the tree (and SIGCONT, without which a stopped process would not act on it), keeps looking for processes started meanwhile, and sends SIGKILL to what is left after 3 seconds. It gives up on a process that does not go even then, such as another user's.
- **Close** on a tab closes the monitor's dialog (the app panel stays open), shows the tab and asks there (`showAndAskToClose` in [tabs-command.ts](../src/lib/tabs-command.ts)), since the user can only decide about a tab they see. Only a shown tab is known to have unsaved edits, and only once its editor is ready, so the question keeps up with that and offers to save them. Closing a terminal's tab ends its shell. A terminal without a tab is ended from the monitor, and a tab open in another window is closed there.
- **Restart Language Server** has its client reconnect to a fresh one (`restartSessions`).

## Freezing a terminal

**Freeze** and **Resume** post to `/api/terminals/frozen`, and `TerminalManager.freeze` and `resume` in [terminal-manager.ts](../src/server/terminal-manager.ts) stop and continue the shell with everything below it ([process-tree.ts](../src/lib/process-tree.ts), which the terminal host uses too). Only a whole terminal can be frozen, never one Loxel itself runs in, and only if a terminal host is the shell's parent, so that a reused number is not taken for the shell. What has detached from the terminal keeps running.

- **Order.** SIGSTOP goes to the shell first and to its programs after it, and SIGCONT the other way. A shell that sees its program stop treats it as suspended with Ctrl+Z and takes the terminal back. This was tried with zsh, bash 3.2 and 5.3, and fish, also nested, and with vim, less and Claude Code.
- **Jobs the user had suspended with Ctrl+Z** stay suspended. The system shows them like frozen ones, so `suspendedJobs` in the session's meta lists them, which the terminal host keeps across server restarts.
- **Input** to a frozen terminal is dropped. The kernel would keep it for the program, and a Ctrl+C typed while nothing answered would end the program as soon as it is resumed.
- **Redrawing.** Claude Code draws below its old screen when it is resumed, but clears the screen when the height changes. So a resumed terminal is one row shorter for a moment.
- **The state** is that of the shell in the list of processes. The server reads it when it takes over the terminals after a restart, and again when a sample of the monitor disagrees with it, except just after a freeze or resume, which a busy computer can take a moment to carry out. `GET /api/terminals` reports it as `isFrozen`, and `terminals_changed` announces a change, so tabs show it without the monitor.
- **Nothing stays frozen without its terminal.** Stopped processes do not act on a hangup. So the manager resumes a frozen terminal before it ends it (its tab closed, its worktree removed, Loxel quit) and when its host is lost, and a host resumes every session it ends, with or without a server. The limit is a shell or host killed from outside: programs in sessions of their own can stay stopped, and are ended from **Detached**. Quit and Keep Terminals, Restart Loxel and an update leave a terminal frozen, and its tab still offers to resume it.

## Showing it

[ResourceMonitor.tsx](../src/components/resource-monitor/ResourceMonitor.tsx) is the content and knows nothing of what holds it: its dialog ([ResourceMonitorDialog.tsx](../src/components/resource-monitor/ResourceMonitorDialog.tsx)), or in its panel mode an app panel ([ResourceMonitorPanel.tsx](../src/components/resource-monitor/ResourceMonitorPanel.tsx), see [App panels](PANELS_AND_LAYOUT.md#app-panels)), which is the app's rather than one worktree's, as the monitor is about all of them. Live, the table shows from the second sample, the first with CPU use, which it is sorted by at first, so its rows don't all move as that comes in; when the order changes later, rows glide to their new places (`useRowGlide` in [ResourceTable.tsx](../src/components/resource-monitor/ResourceTable.tsx)).

Rows keep their places while the pointer is on the table, so that a refresh cannot move another row under a click; rows that appear meanwhile go below their siblings. Many processes of one name, side by side or each started by the last, become one row (`MIN_GROUP_SIZE`): a command that keeps starting itself can make thousands.

**Internal rows.** Each row is either what the user opened or something Loxel runs for itself (`isInternal`). A worktree's language servers and tools share one row, **Loxel internals**, which starts collapsed and comes last. They and everything below **Loxel itself** are dimmed, except numbers high enough to be highlighted, so that a language server that runs away is still noticed.

**Keyboard.** Rows carry the files tree's `data-tree-*` attributes, so `useTreeKeyboardNav` moves through them ([FILES_TREE.md](FILES_TREE.md#keyboard)). The filter and the table lead into each other with the arrow keys. A key pressed on a row fixes the order for `KEY_HOLD_MS`, not for as long as the row has the focus: a click focuses a row too, and the list would then stop sorting. The focus stays on its process when the rows are sorted, and goes to the row in its place when the process ends (`useRowCursor` in [ResourceTable.tsx](../src/components/resource-monitor/ResourceTable.tsx)).

Columns are resized by their left edges, because the first column takes the remaining space. The handle and the drag are shared with the commit graph ([column-resize-handle.tsx](../src/components/ui/column-resize-handle.tsx)). The widths are kept in the UI store. Rows use the sidebar's avatars, the icons of terminal tabs, the explorer's file icons and the favicons of browser tabs. The server finds the known program of each process (`program`, by [terminal-programs.ts](../src/lib/terminal-programs.ts)) from its arguments, which `command` joins, so the `node` that runs Vite has Vite's logo; a new language server needs an entry in [ResourceIcon.tsx](../src/components/resource-monitor/ResourceIcon.tsx).

A cell shows the total, and beside it a smaller number for the own use where it differs, because most processes have nothing below them. The tooltip of the CPU cell says how much of the total came from finished commands. Each view keeps its own sort order (`Sort`, where `own` picks the own use): the tree starts with the total and the flat list with the own use.

**Adding a resource**: add it to `ProcessUsageSchema`, then to `RESOURCES`, `Usage` and its sum in [resource-tree.ts](../src/lib/resource-tree.ts), give it an icon in `RESOURCE_ICONS` in [ResourceIcon.tsx](../src/components/resource-monitor/ResourceIcon.tsx), and describe its column in `RESOURCE_COLUMNS` in [ResourceTable.tsx](../src/components/resource-monitor/ResourceTable.tsx). Sorting, bars and widths follow from these. One that is near zero for most rows goes in `DEFAULT_HIDDEN_COLUMNS`, so that its column is hidden until the user shows it.

A row's actions are in its context menu ([RowMenu.tsx](../src/components/resource-monitor/RowMenu.tsx)), which has the same items for every row and disables those that do not apply. Only language servers have one more, to restart them. A header's menu picks what the column sorts by and which columns are shown. The UI store keeps only the columns the user changed (`isColumnShown`), so a new column starts with its own default for everyone. A view whose sort column is hidden sorts by the first resource shown, or by name. Both menus are rendered inside the dialog (`container` of [context-menu.tsx](../src/components/ui/context-menu.tsx)), since a modal dialog covers everything outside it. The order of the rows stays fixed while a row's menu is open.

The user can hide groups of rows (`RESOURCE_GROUPS` in [resource-tree.ts](../src/lib/resource-tree.ts)). As with columns, the UI store keeps only the groups the user changed (`isGroupShown`). This applies to tabs and top-level processes, never to what runs below them. Project and worktree totals only count what is listed, so that they match the rows below them. The bars at the bottom count everything (`totalUsage`).
