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

## Driving a page (browser use)

To test a web app yourself (click through it, fill forms, read the console, take screenshots), open it with `--browser-use` and drive it with `loxel browser-use`. The user approves each tab and site in a bar on the tab, and you act with their logins on that site. Plain `loxel <url>` stays the way to just show the user a page: use `--browser-use` only when you will drive it.

```sh
page=$(loxel --browser-use http://localhost:5173)   # opens it, asks the user, prints the page id
loxel browser-use "$page" snapshot                  # accessibility tree, refs like [ref=e12]
loxel browser-use "$page" click e12
loxel browser-use "$page" fill e15 "user@example.com"
loxel browser-use "$page" press Enter
loxel browser-use "$page" screenshot                # prints the PNG's path
loxel browser-use "$page" console                   # console messages since the last call
loxel browser-use "$page" stop                      # done with this page
```

- `loxel --browser-use <url>` opens the page in a new tab, with the usual open flags, waits until the user answers, and prints the page's id (`lxp_…`). On Deny, or after 5 minutes with no answer, it prints `loxel: <reason>` and exits 1: tell the user what you wanted to test and don't retry unless they ask. `--tab <tab>` asks for a tab that is already open, matched by its title or URL.
- Every command takes the page id first. Nothing is remembered between commands, so keep the id, and drive several pages at once by keeping each one's id. The id is also the page's credential while it is under control: keep it out of logs, commits and files.
- Take a `snapshot` before acting and again after anything that changes the page: refs come from that page's latest snapshot. Other commands: `dblclick`, `hover`, `select <ref> <value>...`, `check`, `uncheck`, `type <text>`, `goto <url>`, `back`, `forward`, `reload`, `wait <text | seconds>`, `eval <expression>`, `network`, `close`. `loxel browser-use` alone lists them.
- `new-tab [<url>]` opens another page next to this one and prints its id; `pages` lists this page and the pages it opened (a link opened in a new tab, say), with their ids.
- Control covers the approved sites (a site is a domain with its subdomains, on one scheme; `localhost` covers every port). If the page goes to another site, commands say it is paused while the user is asked; try again once they answer.
- Control of a page ends when your terminal ends, the user presses Stop, its tab closes, `stop`, or nothing used it for 10 minutes. Then its id stops working: ask again with `--browser-use`.
- Page dialogs (`alert`, `confirm`, `prompt`) wait for the user, and file uploads aren't supported: ask the user for those steps.

### With another CDP tool

`loxel browser-use "$page" endpoint` prints a Chrome DevTools Protocol endpoint (`--ws` for the WebSocket form) for a tool of your own, seeing the page and the pages it opened: Playwright CLI `attach --cdp=`, Playwright MCP `--cdp-endpoint`, chrome-devtools-mcp `--browserUrl`, agent-browser `--cdp`, `chromium.connectOverCDP()`, or `puppeteer.connect({ browserURL })`.

- The tool sees an ordinary browser whose only tabs are those pages. New pages it opens become Loxel tabs (one on another site waits for the user); closing a page closes the tab. Browser contexts, other sites' cookies, storage and frames, and browser-wide settings are refused with an error naming Loxel. A page that goes to another site detaches from the tool and comes back as a new page once allowed.
- One client per page: while your tool is connected, `loxel browser-use` commands on its pages are refused, and the other way round.
