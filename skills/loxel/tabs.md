# Listing and arranging tabs

```sh
loxel tabs --json                           # the worktree of your current directory
loxel tabs --json --worktree ../fix-login   # another worktree, even one no window shows
loxel tabs --json | jq -r '.tabs[] | select(.type == "terminal") | "\(.title) \(.running)"'
```

It prints, for a worktree with one group on the left and two stacked on the right:

```json
{
  "worktree": "/me/app",
  "windowId": "0b6e…",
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
    { "id": "…", "title": "claude", "group": "gb21e", "active": true, "visible": true, "…": "…" }
  ]
}
```

Use it to understand what the user means by "the right panel", "the one below App" or "the previous tab":

- `layout` is a group, or `children` arranged `left-to-right` or `top-to-bottom`, in that order. Above, `g7f3a` is on the left, and `g04c9` is over `gb21e` on the right.
- `tabs` lists each group's tabs in tab-bar order, so a tab's neighbours in the list, in the same group, are its neighbours on screen.
- `shown`: whether the window shows this worktree now. `maximized`: the one group on screen while maximized, else `null`. `floating` lists groups floating over the others, if any.

Each tab has:

- `id`: identifies the tab in its worktree, also after it moves, a worktree switch or a reload. Treat it as opaque. It is not the `lxp_…` page id that `loxel browser-use` takes.
- `type` (`terminal`, `browser`, `code-editor`, `markdown-editor`, `drawing`, `media`, `diff`, `database`) and `title`.
- `source`: what a `diff` shows (`git` changes, a `patch`, or two `files`) or a `code-editor` shows (a `file`, or `virtual` text with no file).
- `active`: the worktree's active tab. `visible`: the tab in front in its group. `group`: where the tab is now, a name from `layout`. A group keeps its id until it closes, also after its tabs move, a worktree switch, a reload or a restart, but a tab can move to another group, so read it again before using it.
- `filePath` on tabs showing a file, `url` on browser tabs.
- `running` on terminals: whether the shell runs. It stays open after its command exits, so this doesn't tell you the command finished.
- `unread` on terminals and browser tabs: a notification the user hasn't seen.

Things to know:

- Tabs belong to a window. Your terminal's window answers, or, if it is closed, the one the user is working in. The answer is live.
- What you open in the background in a worktree the user isn't looking at is listed with `"group": null` until they go there.
- Incognito tabs are never listed.
- It never launches Loxel or opens a window: with none open it fails.

## Changing tabs

When the user asks you to rearrange or clean up their tabs, list them first, then name tabs by `id` and groups by `group`. Each command takes `--worktree <path>`, like the list.

```sh
loxel tabs move <tab> --group <group>        # last in the group; add --first to put it first
loxel tabs move <tab> --before <tab>         # or --after <tab>: beside that tab, in its group
loxel tabs focus <tab>                       # show it to the user, switching worktree if needed
loxel tabs close <tab>...
loxel group merge <group> --into <group>     # move all its tabs to the end of the other group
loxel group maximize <tab|group>
loxel group restore                          # undo maximize
```

- They print nothing on success. Otherwise each problem is a line on stderr, and the exit code is 1; `close` still closes the other tabs.
- `close` leaves a tab with unsaved edits open, always. It leaves a terminal running a program open unless you pass `--force`, which ends the program: another agent, a dev server, or your own terminal. Use it only when the user asked for that terminal to go.
- Only `focus` moves the user: use it when they asked to see the tab. The others keep their tab and cursor, though closing the tab they are on, or maximizing another group, takes the keyboard from them.
- They work in a worktree the user isn't looking at, except `maximize`. A tab with `"group": null` can't be moved yet.
