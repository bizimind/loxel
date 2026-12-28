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
- **Comments** — code review sessions and comment threads

Every tool panel has a button that shows or hides it. Point at the small grip on the left edge of the first card to reveal the side panels' buttons (Project Files, Changes, Comments); Git and Logs are in the status bar after the branch; the Resource Monitor, notifications and settings, which are the app's rather than a worktree's, are in the bar at the window's right edge. Drag a side panel's button to the other side's buttons to move the panel there (Project Files and Changes can each sit on the left or the right; Comments stays on the left), or onto another button to put it before that one; while you drag, the places you can drop it are outlined and their buttons wiggle. Git and Logs always stay at the bottom. Toggle panels without touching the mouse:

| Panel            | Shortcut       |
| ---------------- | -------------- |
| Project Files    | `Cmd+Shift+E`  |
| Changes          | `Cmd+Shift+C`  |
| Git              | `Ctrl+Shift+G` |
| Comments         | `Ctrl+Shift+R` |
| Logs             | `Ctrl+Shift+L` |
| Worktree sidebar | `Ctrl+Alt+B`   |

The **worktree sidebar** to the far left lists your projects and their worktrees. Collapse or expand it with the sidebar button at the top left of the window, next to the window buttons, or `Ctrl+Alt+B`. Collapsed, it is a narrow rail of worktree icons; expanded, drag its right edge to resize it (double-click the edge to reset the width).

If the window loses its connection to the Loxel server, for example while the server restarts for an update, the status bar says **Reconnecting…** (on Home, an unplugged icon pulses at the top right of the window). Loxel reconnects by itself, and everything on screen catches up with what changed meanwhile. Click it to try again right away. If it says **Server restarted, reload** instead (on Home, a reload icon there), the server no longer accepts the window and it stops retrying: click it to reload the window. Edits you had not saved yet are kept and saved after the reload.

**Settings > Layout** sets which side panels the left and right sides hold and open by default, and their widths, for new worktree layouts.

### App panels

The Resource Monitor, notifications and Settings open as a dialog or popover by default. Click the panel icon at the top right of one to keep it open as a panel at the edge of the window instead, next to the bar holding its button; the same icon in the panel turns it back. A panel like this belongs to the whole app rather than to a worktree: it stays open, at the width you gave it, as you switch worktrees and on Home, so you can watch what a setting changes, such as the theme or a font, while you work. One of them shows at a time, beside the worktree's own side panel; drag its button to the left bar to have it open on the left. Where you put these buttons applies to every worktree. In the Settings panel, changes apply as you make them, without Save or Cancel. Its button, its shortcut (`Cmd+,` for Settings, `Cmd+Alt+U` for the Resource Monitor) and `Ctrl+Shift+Space` open and close it.

### Center

The center area is the main content area. Every editor and interactive view opens here by default:

- **Diff viewer** — side-by-side or unified diff for commits and working tree changes
- **Code editor** — Monaco-based editor with language server features, format on save, and autosave
- **Markdown editor** — live preview markdown editing for repo files and drafts
- **Excalidraw** — whiteboard and diagram editor
- **Terminals** — full-featured terminal tabs
- **Browser** — web pages, with DevTools and bookmarks; see [Browser](/docs/browser)
- **Media viewer** — images, SVGs, and videos

Click the **+** after a group's tabs to open a new terminal, browser, plan, drawing or the database as a tab in that group; the menu lists each one's shortcut.

Double-click a terminal or file tab's title, right-click the tab and choose **Rename**, or press `Cmd+Shift+R` (**Rename Tab** in the command palette) to rename the active tab; renaming a file tab renames the file. Press `Enter` to apply the new name or `Esc` to cancel, and focus returns to the panel you were working in. The tab menu also copies a file's name or path, closes other tabs, and on macOS offers **Reveal in Finder** and **Open In**.

Press `Cmd+Shift+T` (**Reopen Closed Tab** in the command palette) to bring back the tab you last closed in this worktree; keep pressing to go further back. It returns to its place among its group's tabs, or to the active group if its group is gone. Editors and browsers come back on the same file or page, a code editor with its cursor where you left it. A browser's back and forward history doesn't come back, and a terminal's session ended when you closed it, so you get a new terminal with the same title. Closed tabs are remembered until you close the window.

Press `Ctrl+Shift+Enter` while focus is in a center panel (**Maximize Group** in the command palette), or right-click a tab and choose **Maximize Group**, to let a group fill the center area. Tool panels can't be maximized: there `Ctrl+Shift+Enter` works like `Enter`, so modifiers still held from `Ctrl+Shift+Arrow` don't get in the way. The other groups stay open behind it, and terminals in them keep running at their size. The tool panels and sidebars stay where they are. Next and previous tab stay inside the group, and `Ctrl+Shift+Arrow` skips the hidden groups. To get them back, press the shortcut again, choose **Restore Group Size**, or click the icon at the right of the group's tabs. Going to a tab in another group, opening a new split, or reloading the window also restores them, and switching to another worktree and back does too.

### Right sidebar

The right sidebar is empty by default, and takes Project Files or Changes moved there.

### Bottom

The bottom zone holds views that benefit from a full-width horizontal strip, and always has:

- **Git** — the interactive commit graph with branch and tag labels, and the branch list
- **Logs** — the Loxel server's log stream

### Status bar

The status bar runs across the bottom edge of the window and is always visible. It shows:

- **Active branch** — the current branch name for the active worktree
- **Upstream tracking** — `↑ X ↓ Y` (commits ahead / behind) and the upstream branch name
- **Working tree counts** — staged, modified, untracked, and conflicted file counts
- **Git and Logs** — the buttons that show or hide the bottom panels
- **Connection and updates** — **Reconnecting…** while the window is reconnecting to the Loxel server, and **Update** when an update is ready
- **Indentation and line endings** — while a code file is the active editor, its indentation and where it came from, and `LF` or `CRLF`; click the indentation to change it (see [Indentation](/docs/editor#indentation))
- **Python interpreter** — while a Python file is the active editor, the worktree's interpreter; click it to choose another (see [Python environment](/docs/languages/python#python-environment))
- **JDK** — while a Java or Kotlin file is the active editor, the worktree's JDK; click it to choose another (see [JDK detection](/docs/languages/java#jdk-detection))
- **Rust toolchain** — while a Rust file is the active editor, the worktree's toolchain; click it to choose another (see [Rust toolchain](/docs/languages/rust#rust-toolchain))
- **Chord progress** — the keys typed so far while a chord shortcut such as `Cmd+\` is waiting for its next key

---

## Rearranging panels

Grab any panel tab and drag it to:

- A different group to move it there
- The edge of an existing group to split that group horizontally or vertically

To move a side panel to the other side, drag its header or its button there.

Drag the empty space after a group's tabs to move the whole group. Loxel has no title bar: the tab rows along the top of the window stand in for it, so there that space moves the window instead, and double-clicking it zooms the window like a title bar.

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

`Ctrl+Cmd+Arrow` moves what has focus. In the editor area, it moves the active panel into the neighboring group in the arrow direction. In a side panel, or on a toolbar button, `Ctrl+Cmd+Left` and `Ctrl+Cmd+Right` move it to the left or right side, and `Ctrl+Cmd+Up` and `Ctrl+Cmd+Down` move its button up or down among the others. In the worktree sidebar, see [Worktrees and Tasks](/docs/worktrees-and-tasks).

**Move a panel into a new split:**

`Cmd+\` then `Shift+Arrow` splits the current group in the arrow direction and moves the active panel into the new split.

**Move focus without moving the panel:**

`Ctrl+Shift+Arrow` moves keyboard focus to the panel group in the arrow direction, leaving the panel itself in place. Past the center's edge it continues into the side panels' toggles, the right tools bar and the worktree sidebar, and down into the bottom panel, or its toggles in the status bar when it is closed (left and right move between them). In the side panels' toggles and the right tools bar, up and down step through the buttons and go round from the last to the first. `Ctrl+Shift+Space` collapses or expands the sidebar or panel that holds focus.

---

## Per-task layouts

Every aspect of the layout — panel positions, group splits, sizes, orientations, and the active panel in each group — is saved per task. When you switch to another task, Loxel saves the current layout and restores the one you left in the task you're switching to.

Layouts are saved by Loxel, not by the window, so they survive closing windows and restarting the app. See [Worktrees & Tasks](/docs/worktrees-and-tasks#per-task-layouts) for how layouts behave across multiple windows.

---

## When a panel fails

If a panel hits an error, it shows an error message and a reload button in place of its content. The rest of the layout continues to work normally. A crash in the diff viewer does not affect your terminal or the file tree.
