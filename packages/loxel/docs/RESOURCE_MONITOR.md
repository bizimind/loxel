# Resource Monitor

How the Resource Monitor finds the processes Loxel runs, measures them, says what each works for, and ends or freezes them. What it offers users is in the site's [Resource Monitor page](../../site/src/content/docs/resource-monitor.md).

## Data flow

The server samples only when a window asks (`GET /api/resource-usage`), and a window asks only while the dialog is mounted ([use-resource-usage.ts](../src/queries/use-resource-usage.ts)), so a closed monitor costs nothing, except for [counting tool runs](#tools-loxel-runs). The server reports each process's own use and its owner ([resource-usage-model.ts](../src/api/resource-usage-model.ts)); the window adds up totals and names projects, worktrees and tabs, which only it knows ([resource-tree.ts](../src/lib/resource-tree.ts), pure and tested without a window).

`ResourceMonitor` in [resource-monitor.ts](../src/server/resource-monitor/resource-monitor.ts) keeps the last sample. CPU and disk use are what a process's counters grew by between two samples (`perSecond`), so the first one has none (`null`, shown as "…"), and one older than `MAX_SAMPLE_GAP_MS` is not compared with. Windows asking close together share a sample.

## Whose a process is

The server knows some processes by number: the app, itself, the terminal hosts, each terminal's shell and each language server (`MonitoredProcesses`), and the [tools](#tools-loxel-runs) running right now. `processesBelow` in [process-owners.ts](../src/server/resource-monitor/process-owners.ts) gives every other process to the closest of these above it. So each process counts once, a shell belongs to its terminal rather than to the terminal host above it, and a language server to its worktree rather than to the server that started it.

A tab that uses a language server is linked to its row, never charged for it: the server is shared by the worktree's tabs, and Loxel cannot tell which one keeps it busy. The link comes from the languages the client declares (`getLanguageServerInfo` in [lsp-client.ts](../src/lib/lsp-client.ts)).

**Detached processes** were started in a terminal and are no longer below its shell. They are known two ways: the monitor remembers the terminal it saw each process in, and a process it never saw there is looked up by the `LOXEL_*` variables in its environment. Both are limits by design:

- The environment must name this Loxel's CLI socket. An app and a dev or demo Loxel run side by side, and what runs in one's terminals is not detached from the other's. (A Loxel started in a terminal is itself below that terminal's shell, like any program, and ends with it.)
- macOS hides the environment of its own programs (`/bin/zsh`, `/usr/bin/python3`), so one of those that detached before the monitor was first opened is not listed.

Environments hold secrets: `readTerminalMarkers` keeps the marker only, and nothing else of them is stored, logged or sent.

## Tools Loxel runs

Git, ripgrep, formatters and linters mostly end within a fraction of a second, before a sample can see them. So [tool-runs.ts](../src/server/tool-runs.ts) counts them where they are started: `runGit` reports each git command, and other places wrap the process they start in `trackTool`.

This is the one part that also works while the monitor is closed, since "runs in the last minute" needs the last minute. It keeps a few numbers per tool, git subcommand and worktree, in memory only, and drops them once the tool has not run for a minute. It records the tool's name, git's subcommand and the worktree, never arguments or other paths. The directory a tool works in is turned into its worktree right away (`findWorktreesWith`). A tool that works for no known worktree is listed under Loxel itself. So are its runs in worktrees with nothing else listed, added up in one row (`toolNodes` in [resource-tree.ts](../src/lib/resource-tree.ts)): Loxel checks the Git status of every worktree, and dozens of idle ones would hide those in use.

A tool that is running when a sample is taken is a process with an owner like any other, which moves it and everything below it from the server to its worktree. The CPU time of a run is known when it ends, and counts for the sample interval it ended in. A run that a sample has already seen is left out of this, because its row has shown its CPU use, so no run counts twice. Memory and disk use are only known for running processes.

Git commands run with `Bun.$` or `spawnSync`, such as cloning a project, are not counted, and neither are a few linters and version checks. To add a tool, wrap its `Bun.spawn` in `trackTool`. The name must be fixed or a program's name, not a path.

## Measuring

[process-reader.ts](../src/server/resource-monitor/process-reader.ts) lists every process with one `ps`, then reads what costs more for Loxel's processes only.

- **Memory** is what only that process holds, with what is compressed or swapped out. An idle process is mostly swapped out, so its resident size says little. On macOS it is the footprint Activity Monitor shows, from `proc_pid_rusage` through `bun:ffi` ([macos-rusage.ts](../src/server/resource-monitor/macos-rusage.ts)); on Linux, `RssAnon` plus `VmSwap`.
- **CPU** comes from `ps` on macOS and `/proc/<pid>/stat` on Linux, whose `ps` rounds to seconds. A process that starts and ends between two samples is not seen, unless it is one of the [tools Loxel runs](#tools-loxel-runs).
- **Disk** is the data read from and written to the disk, not what the cache answers: from the same `proc_pid_rusage` call on macOS, and `/proc/<pid>/io` on Linux. Linux adds the use of an ended process to its parent, which would then seem to do all of it at once, so `withEndedDisk` takes out what the last sample already counted. That happens once the parent has collected the ended process, which can be later than its end (`unreaped`). What a process does between its last sample and its end counts for its parent on Linux, and is not seen on macOS.
- **Last active** is the later of the terminal device's modification and access times, which also covers terminals older than the server.

## Stopping things

- **End Process** posts to `/api/resource-usage/end`. The server takes only processes the last sample listed as a terminal's or detached, never Loxel's own nor one Loxel runs below, each named by its number and start time, since an ended process's number can be reused. `endProcessTrees` in [kill-process-tree.ts](../src/server/kill-process-tree.ts) sends SIGTERM to the tree (and SIGCONT, without which a stopped process would not act on it), keeps looking for processes started meanwhile, and sends SIGKILL to what is left after 3 seconds. It gives up on a process that does not go even then, such as another user's.
- **Close Terminal** closes the tab, which ends the shell. A terminal shown in another window is closed there.
- **Restart** on a language server has its client reconnect to a fresh one (`restartSessions`).

## Freezing a terminal

**Freeze** and **Resume** post to `/api/terminals/frozen`, and `TerminalManager.freeze` and `resume` in [terminal-manager.ts](../src/server/terminal-manager.ts) stop and continue the shell with everything below it ([process-tree.ts](../src/lib/process-tree.ts), which the terminal host uses too). Only a whole terminal can be frozen, never one Loxel itself runs in, and only if a terminal host is the shell's parent, so that a reused number is not taken for the shell. What has detached from the terminal keeps running.

- **Order.** SIGSTOP goes to the shell first and to its programs after it, and SIGCONT the other way. A shell that sees its program stop treats it as suspended with Ctrl+Z and takes the terminal back. This was tried with zsh, bash 3.2 and 5.3, and fish, also nested, and with vim, less and Claude Code.
- **Jobs the user had suspended with Ctrl+Z** stay suspended. `ps` shows them like frozen ones, so `suspendedJobs` in the session's meta lists them, which the terminal host keeps across server restarts.
- **Input** to a frozen terminal is dropped. The kernel would keep it for the program, and a Ctrl+C typed while nothing answered would end the program as soon as it is resumed.
- **Redrawing.** Claude Code draws below its old screen when it is resumed, but clears the screen when the height changes. So a resumed terminal is one row shorter for a moment.
- **The state** is that of the shell in `ps`. The server reads it when it takes over the terminals after a restart, and again when a sample of the monitor disagrees with it, except just after a freeze or resume, which a busy computer can take a moment to carry out. `GET /api/terminals` reports it as `isFrozen`, and `terminals_changed` announces a change, so tabs show it without the monitor.
- **Nothing stays frozen without its terminal.** Stopped processes do not act on a hangup. So the manager resumes a frozen terminal before it ends it (its tab closed, its worktree removed, Loxel quit) and when its host is lost, and a host resumes every session it ends, with or without a server. The limit is a shell or host killed from outside: programs in sessions of their own can stay stopped, and are ended from **Detached**. Quit and Keep Terminals, Restart Loxel and an update leave a terminal frozen, and its tab still offers to resume it.

## Showing it

[ResourceMonitor.tsx](../src/components/resource-monitor/ResourceMonitor.tsx) is the content and knows nothing of the dialog around it ([ResourceMonitorDialog.tsx](../src/components/resource-monitor/ResourceMonitorDialog.tsx)): panels belong to one worktree's layout, and this is about all of them.

Rows keep their places while the pointer is on the table, so that a refresh cannot move another row under a click on End Process; rows that appear meanwhile go below their siblings. Many processes of one name, side by side or each started by the last, become one row (`MIN_GROUP_SIZE`): a command that keeps starting itself can make thousands.

Columns are resized by their left edges, because the first column takes the remaining space. The handle and the drag are shared with the commit graph ([column-resize-handle.tsx](../src/components/ui/column-resize-handle.tsx)). The widths are kept in the UI store. Rows use the sidebar's avatars and the explorer's file icons; a new language server needs an entry in [ResourceIcon.tsx](../src/components/resource-monitor/ResourceIcon.tsx).

A cell shows the total, and beside it a smaller number for the own use where it differs, because most processes have nothing below them. Each view keeps its own sort order (`Sort`, where `own` picks the own use): the tree starts with the total and the flat list with the own use.

**Adding a resource**: add it to `ProcessUsageSchema`, then to `RESOURCES`, `Usage` and its sum in [resource-tree.ts](../src/lib/resource-tree.ts), give it an icon in `RESOURCE_ICONS` in [ResourceIcon.tsx](../src/components/resource-monitor/ResourceIcon.tsx), and describe its column in `RESOURCE_COLUMNS` in [ResourceTable.tsx](../src/components/resource-monitor/ResourceTable.tsx). Sorting, bars and widths follow from these. One that is near zero for most rows goes in `DEFAULT_HIDDEN_COLUMNS`, so that its column is hidden until the user shows it.

A row's actions are in its context menu ([RowMenu.tsx](../src/components/resource-monitor/RowMenu.tsx)), and a header's menu picks what the column sorts by and which columns are shown. The UI store keeps only the columns the user changed (`isColumnShown`), so a new column starts with its own default for everyone. A view whose sort column is hidden sorts by the first resource shown, or by name. Both menus are rendered inside the dialog (`container` of [context-menu.tsx](../src/components/ui/context-menu.tsx)), since a modal dialog covers everything outside it. The order of the rows stays fixed while a row's menu is open.

The user can hide groups of rows (`RESOURCE_GROUPS` in [resource-tree.ts](../src/lib/resource-tree.ts)). This applies to tabs and top-level processes, never to what runs below them. Project and worktree totals only count what is listed, so that they match the rows below them. The bars at the top count everything (`totalUsage`).
