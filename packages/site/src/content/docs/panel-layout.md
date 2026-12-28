---
title: Panel Layout
description: The five fixed zones, panel rearrangement, keyboard navigation, and the layout each task keeps.
section: "Tasks & context"
order: 3
# Sections that moved; old links to them keep working.
movedAnchors:
  browser-panels: /docs/browser
  per-context-persistence: /docs/panel-layout#per-task-layouts
---

Loxel's workspace is divided into five fixed zones. Within those zones, panels are free-form: you can move them between groups, split areas horizontally or vertically, and resize everything. Each task keeps its own layout, saved as you go and restored when you switch back to it.

---

## The five zones

### Left sidebar

The left sidebar holds dockable tool panels. By default it has:

- **Project Files** — the file tree for the active worktree
- **Changes** — your uncommitted changes; shows a commit's or range's files when commits are selected in the commit graph

Every tool panel has an icon in the tool bars at the window's left and right edges; click an icon to show or hide its panel, or drag it to another zone's tool bar. Toggle panels without touching the mouse:

| Panel            | Shortcut       |
| ---------------- | -------------- |
| Project Files    | `Cmd+Shift+E`  |
| Changes          | `Cmd+Shift+C`  |
| Git              | `Ctrl+Shift+G` |
| Comments         | `Ctrl+Shift+R` |
| Logs             | `Ctrl+Shift+L` |
| Worktree sidebar | `Ctrl+Alt+B`   |

The **worktree sidebar** to the far left lists your projects and their worktrees. Collapse or expand it with the sidebar button at the left of the top bar, or `Ctrl+Alt+B`. Collapsed, it is a narrow rail of worktree icons; expanded, drag its right edge to resize it (double-click the edge to reset the width).

If the window loses its connection to the Loxel server, for example while the server restarts for an update, the top bar shows **Reconnecting…**. Loxel reconnects by itself, and everything on screen catches up with what changed meanwhile. Click it to try again right away. If the top bar shows **Server restarted, reload to reconnect** instead, the server no longer accepts the window and it stops retrying: click it to reload the window. Edits you had not saved yet are kept and saved after the reload.

**Settings > Layout** sets which panels each zone holds and opens by default, and the zones' sizes, for new worktree layouts.

### Center

The center area is the main content area. Every editor and interactive view opens here by default:

- **Diff viewer** — side-by-side or unified diff for commits and working tree changes
- **Code editor** — Monaco-based editor with language server features, format on save, and autosave
- **Markdown editor** — live preview markdown editing for repo files and drafts
- **Excalidraw** — whiteboard and diagram editor
- **Terminals** — full-featured terminal tabs
- **Browser** — web pages, with DevTools and bookmarks; see [Browser](/docs/browser)
- **Media viewer** — images, SVGs, and videos

Double-click a terminal or file tab's title, right-click the tab and choose **Rename**, or press `Cmd+Shift+R` (**Rename Tab** in the command palette) to rename the active tab; renaming a file tab renames the file. Press `Enter` to apply the new name or `Esc` to cancel, and focus returns to the panel you were working in. The tab menu also copies a file's name or path, closes other tabs, and on macOS offers **Reveal in Finder** and **Open In**.

Press `Cmd+Shift+T` (**Reopen Closed Tab** in the command palette) to bring back the tab you last closed in this worktree; keep pressing to go further back. It returns to its place among its group's tabs, or to the active group if its group is gone. Editors and browsers come back on the same file or page, a code editor with its cursor where you left it. A browser's back and forward history doesn't come back, and a terminal's session ended when you closed it, so you get a new terminal with the same title. Closed tabs are remembered until you close the window.

Press `Ctrl+Shift+Enter` while focus is in a center panel (**Maximize Group** in the command palette), or right-click a tab and choose **Maximize Group**, to let a group fill the center area. Tool panels can't be maximized: there `Ctrl+Shift+Enter` works like `Enter`, so modifiers still held from `Ctrl+Shift+Arrow` don't get in the way. The other groups stay open behind it, and terminals in them keep running at their size. The tool panels and sidebars stay where they are. Next and previous tab stay inside the group, and `Ctrl+Shift+Arrow` skips the hidden groups. To get them back, press the shortcut again, choose **Restore Group Size**, or click the icon at the right of the group's tabs. Going to a tab in another group, opening a new split, or reloading the window also restores them, and switching to another worktree and back does too.

### Right sidebar

The right sidebar accepts any tool panel. By default it holds **Comments** (code review sessions and comment threads).

### Bottom

The bottom zone holds views that benefit from a full-width horizontal strip. By default it has:

- **Git** — the interactive commit graph with branch and tag labels, and the branch list
- **Logs** — the Loxel server's log stream

### Status bar

The status bar runs across the bottom edge of the window and is always visible. It shows:

- **Active branch** — the current branch name for the active worktree
- **Upstream tracking** — `↑ X ↓ Y` (commits ahead / behind) and the upstream branch name
- **Working tree counts** — staged, modified, untracked, and conflicted file counts
- **Indentation and line endings** — while a code file is the active editor, its indentation and where it came from, and `LF` or `CRLF`; click the indentation to change it (see [Indentation](/docs/editor#indentation))
- **Python interpreter** — while a Python file is the active editor, the worktree's interpreter; click it to choose another (see [Python environment](/docs/languages/python#python-environment))
- **JDK** — while a Java or Kotlin file is the active editor, the worktree's JDK; click it to choose another (see [JDK detection](/docs/languages/java#jdk-detection))
- **Rust toolchain** — while a Rust file is the active editor, the worktree's toolchain; click it to choose another (see [Rust toolchain](/docs/languages/rust#rust-toolchain))
- **Chord progress** — the keys typed so far while a chord shortcut such as `Cmd+\` is waiting for its next key
- **New panel buttons** — open a new markdown editor, drawing, browser, or terminal

---

## Rearranging panels

Grab any panel tab and drag it to:

- A different group to move it there
- The edge of an existing group to split that group horizontally or vertically
- A zone boundary to move it between zones

You can also split the current panel from the keyboard:

| Action                    | Shortcut                                                          |
| ------------------------- | ----------------------------------------------------------------- |
| Split (same panel type)   | `Cmd+\` then an arrow                                             |
| Split as a new panel type | `Cmd+\` then `T` / `M` / `D` / `B`, then an arrow                 |
| New tab in the group      | `Cmd+\` then `Enter` (same type), or the type letter then `Enter` |

---

## Keyboard panel navigation

Move focus between panels without the mouse.

**Focus a specific panel by position:**

`Cmd+1` through `Cmd+9` focus the first through ninth panel in the center area, counting each group's tabs in turn.

**Cycle through open panels:**

- `Ctrl+Tab` or `Cmd+Shift+]` — next panel
- `Ctrl+Shift+Tab` or `Cmd+Shift+[` — previous panel

**Move a panel to an adjacent group:**

`Ctrl+Cmd+Arrow` moves the active panel into the neighboring group in the arrow direction.

**Move a panel into a new split:**

`Cmd+\` then `Shift+Arrow` splits the current group in the arrow direction and moves the active panel into the new split.

**Move focus without moving the panel:**

`Ctrl+Shift+Arrow` moves keyboard focus to the panel group in the arrow direction, leaving the panel itself in place. Past the center's edge it continues into the side tool bars and the worktree sidebar, and down into an open bottom panel. In a side tool bar, up and down step through the buttons and go round from the last to the first. `Ctrl+Shift+Space` collapses or expands the sidebar or panel that holds focus.

---

## Per-task layouts

Every aspect of the layout — panel positions, group splits, sizes, orientations, and the active panel in each group — is saved per task. When you switch to another task, Loxel saves the current layout and restores the one you left in the task you're switching to.

Layouts are saved by Loxel, not by the window, so they survive closing windows and restarting the app. See [Worktrees & Tasks](/docs/worktrees-and-tasks#per-task-layouts) for how layouts behave across multiple windows.

---

## When a panel fails

If a panel hits an error, it shows an error message and a reload button in place of its content. The rest of the layout continues to work normally. A crash in the diff viewer does not affect your terminal or the file tree.
