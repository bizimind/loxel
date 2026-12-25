# Listing tabs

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
      { "group": "g1" },
      { "arrange": "top-to-bottom", "children": [{ "group": "g2" }, { "group": "g3" }] }
    ]
  },
  "tabs": [
    { "id": "…", "title": "claude", "group": "g3", "active": true, "visible": true, "…": "…" }
  ]
}
```

Use it to understand what the user means by "the right panel", "the one below App" or "the previous tab":

- `layout` is a group, or `children` arranged `left-to-right` or `top-to-bottom`, in that order. Above, `g1` is on the left, and `g2` is over `g3` on the right.
- `tabs` lists each group's tabs in tab-bar order, so a tab's neighbours in the list, in the same group, are its neighbours on screen.
- `shown`: whether the window shows this worktree now. `maximized`: the one group on screen while maximized, else `null`. `floating` lists groups floating over the others, if any.

Each tab has:

- `id`: identifies the tab in its worktree, also after it moves, a worktree switch or a reload. Treat it as opaque. It is not the `lxp_…` page id that `loxel browser-use` takes.
- `type` (`terminal`, `browser`, `code-editor`, `markdown-editor`, `drawing`, `media`, `diff`, `database`) and `title`.
- `source`: what a `diff` shows (`git` changes, a `patch`, or two `files`) or a `code-editor` shows (a `file`, or `virtual` text with no file).
- `active`: the worktree's active tab. `visible`: the tab in front in its group. `group`: where the tab is now, a name from `layout`. Read it again before using it: a closed group's id can be reused.
- `filePath` on tabs showing a file, `url` on browser tabs.
- `running` on terminals: whether the shell runs. It stays open after its command exits, so this doesn't tell you the command finished.
- `unread` on terminals and browser tabs: a notification the user hasn't seen.

Things to know:

- Tabs belong to a window. You get your terminal's window's tabs, or, if it has none saved for that worktree, those of the window used last.
- The list is what Loxel last saved, about half a second after a change.
- A terminal you opened in the background in a worktree the user isn't looking at is listed with `"group": null` while its shell runs, until they go there. Files and pages opened that way are not listed until then.
- Incognito tabs are never listed.
- It never launches Loxel: with none running it fails.
