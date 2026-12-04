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

To test a web app yourself (click through it, read the console, take screenshots), ask for control of a tab and drive it with any Chrome DevTools Protocol (CDP) tool. The user approves each tab and site in a bar on the tab, and your tool acts with their logins on that site.

```sh
endpoint=$(loxel --control http://localhost:5173)   # waits for the user's answer
playwright-cli attach --cdp="$endpoint"
```

- `loxel --control <url>` opens the page in a new tab and waits until the user answers. On Allow, it prints the endpoint (`http://127.0.0.1:<port>/<token>/`) alone on stdout and exits 0. On Deny, or after 5 minutes with no answer, it prints `loxel: <reason>` and exits 1: tell the user what you wanted to test and don't retry unless they ask.
- `loxel --control --tab <tab>` asks for a tab that is already open, matched by its title or URL. `--ws` prints the WebSocket form (`ws://...`) for tools that need it, such as Puppeteer before 25.13.
- Pass the endpoint to the tool: Playwright MCP `--cdp-endpoint`, Playwright CLI `attach --cdp=`, chrome-devtools-mcp `--browserUrl`, agent-browser `--cdp`, `chromium.connectOverCDP()`, or `puppeteer.connect({ browserURL })`. MCP servers read it only at startup, so pass it when starting one.
- The tool sees an ordinary browser whose only tabs are the ones you control. New pages you open (`newPage()`, `Target.createTarget`) open as Loxel tabs; one on another site waits for the user to allow it. Closing a page closes the Loxel tab. Don't create browser contexts: they're refused.
- Control covers the approved sites (a site is a domain with its subdomains, on one scheme; `localhost` covers every port). If the tab navigates to another site, the page detaches from your tool until the user allows that site; it then comes back as a new page.
- Commands that reach beyond the tab are refused with an error naming Loxel: other sites' cookies and storage, browser-wide settings, permissions and download folders, and frames from other sites inside the page. Requests to other sites don't show up in network events.
- Page dialogs (`alert`, `confirm`, `prompt`) wait for the user, not your tool: avoid triggering them, or ask the user to answer.
- One tool connection at a time: a second one is refused while the first is open. Reconnecting after a disconnect works. Control ends when your terminal ends, the user presses Stop, the tab closes, or no tool has been connected for 10 minutes; ask again with `loxel --control --tab <tab>`.
- The endpoint is a secret: keep it out of logs, commits and files.
