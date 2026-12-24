# Listing tabs

```sh
loxel tabs --json                           # the worktree of your current directory
loxel tabs --json --worktree ../fix-login   # another worktree, even one no window shows
loxel tabs --json | jq -r '.tabs[] | select(.type == "terminal") | "\(.title) \(.running)"'
```

It prints `{ "worktree": "<root>", "windowId": "<id>" | null, "tabs": [...] }`. Each tab has:

- `id`: identifies the tab in its worktree across worktree switches and reloads. Treat it as opaque. It is not the `lxp_…` page id that `loxel browser-use` takes.
- `type` (`terminal`, `browser`, `codeEditor`, `editor` for Markdown, `diff`, ...) and `title`.
- `active`: the worktree's active tab. `visible`: the tab in front in its group. `group`: the same for the tabs of one split.
- `filePath` on tabs showing a file, `url` on browser tabs.
- `running` on terminals: whether the shell runs. It stays open after its command exits, so this doesn't tell you the command finished.
- `unread` on terminals and browser tabs: a notification the user hasn't seen.

Things to know:

- Tabs belong to a window. You get your terminal's window's tabs, or, if it has none saved for that worktree, those of the window used last.
- The list is what Loxel last saved, about half a second after a change.
- A terminal you opened in the background in a worktree the user isn't looking at is listed with `"group": null` while its shell runs, until they go there. Files and pages opened that way are not listed until then.
- Incognito tabs are never listed.
- It never launches Loxel: with none running it fails.
