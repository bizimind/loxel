# Browser panels

## Opening pages

```sh
loxel http://localhost:5173                     # the dev server you just started
loxel https://github.com/org/repo/pull/42        # a PR you opened
loxel --incognito http://localhost:5173          # a signed-out tab, its data in memory only
```

- Only `http://` and `https://` URLs count as URLs; anything else is treated as a path.
- The page opens in the worktree that contains your current directory, or `LOXEL_WORKTREE` outside a git repository. In a Home terminal, which has none, it opens in whatever your window shows. If another window shows that worktree, the page opens there.
- Inside a git repository that isn't one of the user's projects (a cloned dependency, a temp repo), it fails with `No project found for worktree`. Run it from your worktree: `(cd "$LOXEL_WORKTREE" && loxel http://localhost:5173)`.
- `--incognito` takes only URLs and opens only in the window in use.

## Controlling a tab

To test a web app yourself (click through it, fill forms, read the console, take screenshots), ask for control of a tab and drive it with `loxel browser`. The user approves each tab and site in a bar on the tab, and you act with their logins on that site.

```sh
loxel browser open http://localhost:5173   # asks the user; waits for the answer
loxel browser snapshot                     # the page as an accessibility tree, refs like [ref=e12]
loxel browser click e12
loxel browser fill e15 "user@example.com"
loxel browser press Enter
loxel browser screenshot                   # prints the PNG's path
loxel browser console                      # console messages since the last call
loxel browser stop                         # done
```

- `loxel browser open <url>` opens the page in a new tab and waits until the user answers. On Deny, or after 5 minutes with no answer, it prints `loxel: <reason>` and exits 1: tell the user what you wanted to test and don't retry unless they ask. `--tab <tab>` asks for a tab that is already open, matched by its title or URL.
- Take a `snapshot` before acting and again after anything that changes the page: refs come from the latest snapshot. Other commands: `dblclick`, `hover`, `select <ref> <value>...`, `check`, `uncheck`, `type <text>`, `goto <url>`, `back`, `forward`, `reload`, `wait <text | seconds>`, `eval <expression>`, `network`, `tabs`, `tab <index>`, `new-tab [<url>]`, `close-tab`. `loxel browser` alone lists them.
- Control covers the approved sites (a site is a domain with its subdomains, on one scheme; `localhost` covers every port). If the tab goes to another site, a command says it paused while the user is asked; run `loxel browser tabs` after they allow it.
- Control ends when your terminal ends, the user presses Stop, the tab closes, or nothing used it for 10 minutes. Then `open` again.
- Page dialogs (`alert`, `confirm`, `prompt`) wait for the user, and file uploads aren't supported: ask the user for those steps.

### With another CDP tool

`loxel --control <url>` asks the same way, but prints a Chrome DevTools Protocol endpoint (`http://127.0.0.1:<port>/<token>/`) instead, for a tool of your own: Playwright CLI `attach --cdp=`, Playwright MCP `--cdp-endpoint`, chrome-devtools-mcp `--browserUrl`, agent-browser `--cdp`, `chromium.connectOverCDP()`, or `puppeteer.connect({ browserURL })`. `--ws` prints the WebSocket form for tools that need it, such as Puppeteer before 25.13.

- The tool sees an ordinary browser whose only tabs are the ones you control. New pages open as Loxel tabs (one on another site waits for the user); closing a page closes the tab. Browser contexts, other sites' cookies, storage and frames, and browser-wide settings are refused with an error naming Loxel. A tab that goes to another site detaches from the tool and comes back as a new page once allowed.
- One connection at a time: a second one, or `loxel browser` while a tool is connected, is refused. The endpoint is a secret: keep it out of logs, commits and files.
