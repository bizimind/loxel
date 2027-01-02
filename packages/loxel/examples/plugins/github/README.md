# GitHub plugin for Loxel

Shows the open pull requests and issues of the current worktree's repository, with their checks. It reads only. Use it to see what a Loxel plugin looks like: it has no build step and uses nothing but the plugin SDK.

## Try it

1. Sign in to GitHub's command line tool once, if you haven't: `gh auth login`.
2. In Loxel, open Settings > Plugins and turn plugins on.
3. Choose Add Plugin From Folder and pick this folder.
4. Read what it asks for, and choose Allow.
5. Open the GitHub panel from the side panels' notch. Click a pull request or an issue to open it in a tab.

After you change its files, use the reload button next to it in Settings > Plugins.

## How it works

| File                  | What it is                                                           |
| --------------------- | -------------------------------------------------------------------- |
| `loxel-plugin.json`   | The manifest: its two panels, and everything it asks the user for    |
| `list.html`, `.js`    | The side panel. A click opens the other panel with `loxel.openPanel` |
| `details.html`, `.js` | The tab. It gets what to show as the `input` of `loxel.onContext`    |
| `github.js`           | The `gh` commands it runs                                            |
| `ui.js`               | Helpers both share                                                   |
| `style.css`           | Uses the `--loxel-*` variables, so it follows Loxel's theme          |

It gets GitHub's data by running `gh`, which is already signed in as you, so it needs no token of its own. It asks for permission to run `gh`, not for each command, and all the commands it runs are in `github.js`. They only read. A program runs outside the plugin's sandbox, so allow a plugin like this only if you trust it.

How plugins work and everything the SDK offers is in the [docs](https://bizimind.io/docs/build-a-plugin).
