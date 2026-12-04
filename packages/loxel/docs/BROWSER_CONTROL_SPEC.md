# Browser Control Specification

How coding agents, and any other program run in a terminal, control Loxel's browser panels through a standard Chrome DevTools Protocol (CDP) endpoint, with the user's approval for each tab and site. [Open decisions](#open-decisions) lists what is still undecided.

## Goal

An agent working on a web app wants to open the page, click through it, read the console and take screenshots. The user wants to watch that happen in the browser panel beside the terminal, signed in with their own accounts. Loxel offers this without an agent integration of its own: it exposes an endpoint that looks like an ordinary Chromium browser whose only tabs are the browser panels the user approved, so existing tools work unchanged.

| Tool                | How it connects                                                           |
| ------------------- | ------------------------------------------------------------------------- |
| Playwright MCP      | `--cdp-endpoint <http endpoint>`                                          |
| Playwright CLI      | `attach --cdp=<http endpoint>`                                            |
| Playwright library  | `chromium.connectOverCDP(<http endpoint>)`                                |
| chrome-devtools-mcp | `--browserUrl <http endpoint>` (see [Puppeteer clients](#open-decisions)) |
| Puppeteer library   | `puppeteer.connect({ browserURL })`                                       |
| agent-browser       | `--cdp <http endpoint>`                                                   |

Loxel has no concept of an agent: agents are programs that run in its terminals. So browser control is named after control and terminals. A terminal asks for control, the user grants it, and the grant belongs to that terminal.

Browser extensions that drive the user's browser are not an option: Electron gives extensions no native messaging, no `chrome.debugger` and no tab groups. Chromium's own remote debugging port is not one either: it hands any local process Loxel's own windows and every cookie in the browser profile, and on it panels are targets of type `webview`, which Playwright's `connectOverCDP` doesn't list. The packaged app refuses that switch ([Threat model](#threat-model)).

## The pieces

```mermaid
flowchart LR
  subgraph term["Loxel terminal"]
    agent["Agent or script"]
    cli["loxel --control"]
    tool["CDP client<br/>(Playwright, Puppeteer, ...)"]
  end
  server["Loxel server"]
  subgraph app["Electron app"]
    window["Window renderer<br/>(approval bar, indicator)"]
    main["Main process<br/>control endpoint + grants"]
    guest["Browser panel page<br/>(webview guest)"]
  end
  agent --> cli
  agent --> tool
  cli -- "CLI socket" --> server
  server -- "WebSocket" --> window
  window -- "IPC" --> main
  tool -- "CDP over WebSocket<br/>127.0.0.1, secret token" --> main
  main -- "webContents.debugger" --> guest
```

```mermaid
sequenceDiagram
  participant CLI as loxel --control
  participant S as Server
  participant W as Window
  participant M as Main
  CLI->>S: POST /api/browser-control
  S->>W: browser_control_request
  W->>W: open the tab (or find it)
  W->>M: ask (webview, terminal)
  M->>W: approval bar
  W->>M: Allow
  M-->>W: endpoint
  W->>S: POST /api/browser-control/answer
  CLI->>S: GET /api/browser-control/<id> (polling)
  S-->>CLI: endpoint
```

- **The CLI** ([browser-control-request.ts](../src/browser-control-request.ts)) posts the request over the CLI socket and polls for the answer, as described in [TERMINALS.md](TERMINALS.md#the-loxel-cli).
- **The server** ([browser-control-requests.ts](../src/server/browser-control-requests.ts)) hands the request to one window and keeps the answer for the CLI. It holds no grants; it only tells windows when a terminal that holds one ends.
- **The window** ([lib/browser-control.ts](../src/lib/browser-control.ts), [store/browser-control.ts](../src/store/browser-control.ts)) opens or finds the tab, loads its page even in the background, asks main, and posts the answer. It shows the approval bar ([BrowserControlBar.tsx](../src/components/browser/BrowserControlBar.tsx)) and the indicator ([BrowserControlIndicator.tsx](../src/components/browser/BrowserControlIndicator.tsx)).
- **Main** owns the grants and asks the user ([browser-control.ts](../src/electron/browser-control.ts)), runs the endpoint ([browser-control-endpoint.ts](../src/electron/browser-control-endpoint.ts)), plays the browser target for each client connection ([browser-control-session.ts](../src/electron/browser-control-session.ts)) and filters what it relays ([browser-control-commands.ts](../src/electron/browser-control-commands.ts)).

There is never a global remote-debugging port. Main has no browser-wide CDP session to leak: the endpoint's "browser" is played by Loxel.

## Threat model

Browser control guards against a program the user runs, typically a coding agent, reaching more of the user's browser than the user approved, or acting without the user seeing it. It does not try to stop malware that already runs as the user, which has other ways in. It must still never hand such a process a logged-in session the user hasn't approved for control. Two protections outside the endpoint keep that true:

- **Cookies encrypted at rest.** The build turns on Electron's cookie encryption fuse (`electron-builder.yml`), so the browser profile's cookies are encrypted under a key in the user's login keychain and a process can't read them from disk without a keychain prompt.
- **No remote debugging switches.** The packaged app exits at startup when given `--remote-debugging-port` or `--remote-debugging-pipe` (`main.ts`), as Chrome refuses them for its default profile, so a process can't quit Loxel and relaunch it with a debugging port. Dev and demo builds keep the switches for testing.

With those, what a grant newly exposes is the user's logged-in session on the granted sites, in the granted tabs: the client can read the pages, act as the user there and read those sites' cookies. Everything else keeps a grant to exactly that:

- **Who can get a grant.** Only the user, by answering the approval bar. The endpoint is handed out only over the CLI socket, which only the user's own account can open, and only after Allow. The terminal ID the CLI sends can't be verified (any local process can claim one), so it is a hint shown in the prompt, never a credential.
- **Who can use a grant.** A client holding the grant's secret token, one connection at a time: a second connection while one is open is refused, and the indicator says so. The token is a bearer credential for the grant's lifetime. It can show up where the user's other processes can read it (a client's command line, its logs), and such a process can then use the grant while no other client is connected. What it reaches is still only what the user approved, shown by the indicator and ended by Stop. The endpoint listens on `127.0.0.1` only, and answers 404 to requests whose `Host` isn't a loopback name (DNS rebinding) and to requests that carry an `Origin` header (web pages), as Chrome's own debugging port does.
- **What a grant reaches.** Its tabs on its sites, their frames and workers on those sites, and nothing beyond: not other tabs (not even their URLs), not Loxel's own windows, not other sites' cookies, storage or responses, and not browser-wide settings. See [The endpoint](#the-endpoint).
- **What the user sees.** A controlled tab always shows Loxel's indicator, drawn outside the page so the page can't hide or fake it, with a Stop button.
- **Saved decisions.** "Always allow" decisions skip the bar, so main keeps them itself, encrypted with Electron's `safeStorage` in `browser-control-sites.bin` in the app's data directory, not in the plain settings other site decisions use. Without encryption they stay in memory.

A client can't approve its own request. The approval bar is part of Loxel's window, which the endpoint never exposes, and keys a client sends a page never reach Loxel's keybindings ([Commands](#commands)).

## Grants

A grant is what one terminal may control: a secret token, a set of tabs and a set of approved sites. It starts with one tab on one site; each further tab and site joins it only through the user's approval or the [inheritance](#inheriting) rule below. A tab belongs to at most one grant: asking for a tab another grant holds is refused, naming the terminal that holds it, even under Always allow.

**Site** means the scheme plus the registrable domain (eTLD+1), as Chromium defines same-site, with private registries such as `github.io` counted as suffixes ([browser-site.ts](../src/electron/browser-site.ts), on the Public Suffix List that `tldts` bundles). `https://app.example.com` and `https://example.com` are one site, `localhost` on any port is one site, and `http://localhost` and `https://localhost` are two. Loxel's other site decisions are kept by origin; control uses the wider site because a logged-in session usually spans subdomains, and a dev server's frontend and API usually sit on different ports.

### Starting

A grant starts when the user answers Allow on a tab's approval bar, for a tab the CLI opens for `loxel --control <url>` or an existing tab it names with `--tab`. Main waits for the tab's first web page (up to 30 seconds) and asks about that page's site. Incognito tabs ask too: all incognito tabs share one session while any is open, so they may hold logins.

A client can open more tabs through the endpoint (`Target.createTarget`). Each opens as a background tab next to the grant's first tab. One on one of the grant's sites, or on `about:blank` (Playwright's `newPage()`), joins at once, as one the controlled page opens does ([Inheriting](#inheriting)): the client could open it by clicking a link anyway. One on another site shows the approval bar and joins once approved; until then the command waits for the answer. Deny, or no answer within 2 minutes (under Puppeteer's default 3-minute protocol timeout), withdraws the bar, makes the command fail and closes the tab.

"Always allow on <site>" answers later requests for that site without the bar: a new grant, a tab joining one, or a paused tab's new site, still with the indicator.

### Inheriting

A new tab that a controlled tab opens (`target="_blank"`, `window.open` without window features) joins its grant when it opens on one of the grant's sites. One on another site opens normally and asks before it joins.

A popup window (`window.open` with window features) is a child window of Loxel's window with no toolbar or tab ([ELECTRON.md](ELECTRON.md#browser-panels), New tabs), so it has nowhere to show the indicator. Popups are never exposed to the client and stay with the user, which also keeps sign-in flows in the user's hands.

### Pausing on another site

When a controlled tab's main frame starts navigating to a site the grant doesn't cover, redirects included, control pauses before the new document can be read or acted on, and the approval bar asks about the new site. Allow adds the site to the grant and resumes. Deny leaves the tab paused until it returns to an approved site or the grant ends. Returning to an approved site resumes without asking.

Pausing is a hard stop, not just a filter on later commands. Some CDP state a client leaves on a tab outlives a navigation and would act in the new site's document: scripts to evaluate on every new document, bindings, request interception and extra headers. So main stops relaying the tab's events and commands and resets the tab's attachment (detaches it and attaches again, which drops all of that) as the navigation starts. The client sees the tab's target detach, as if the page closed; once control resumes, the tab comes back as a new target under a new session, so Playwright reports it as a new page.

### Ending

A grant ends when:

- no client has been connected for 10 minutes, counted from Allow and from each disconnect,
- the terminal it belongs to ends (the server tells the windows, which tell main),
- the user presses Stop on the indicator, or revokes Always allow for one of its sites in Settings,
- its last tab closes, including from the client (`Target.closeTarget` closes the Loxel tab),
- Loxel quits or restarts, or the window holding its tabs reloads.

Ending releases each tab's attachment, which undoes what the client set on the pages (emulation, interception, injected scripts), closes the connection and invalidates the token. A client may disconnect and connect again with the same token while the grant lives, as MCP servers and CLI daemons do after an idle timeout or a dropped connection. Each disconnect resets the grant's tabs, so requests the client was intercepting are released rather than left waiting, and the next connection starts clean. A grant asked for from outside a Loxel terminal has no terminal to end with, so it ends by the other rules. Grants are never saved to disk.

## The endpoint

### Shape

Main runs one CDP server for all grants, on a random port on `127.0.0.1`, started with the first grant. Each grant's token is part of every URL:

- `http://127.0.0.1:<port>/<token>/` is the HTTP endpoint. `json/version`, `json/list` and `json` under it answer as Chromium's do, listing only the grant's tabs that aren't paused. Playwright and Puppeteer 25.13 and later append `json/version` to the path they're given, so the token survives. Older Puppeteer resolves `json/version` from the host's root and needs the WebSocket URL.
- `ws://127.0.0.1:<port>/<token>/devtools/browser/<id>` is the browser WebSocket that `json/version` names.

The endpoint also accepts the token as an `Authorization: Bearer <token>` header, which keeps it out of URLs and so out of most logs; `json/version` then names the WebSocket without it. Most clients in the [Goal](#goal) table can send one, each spelling the option differently; chrome-devtools-mcp sends headers only with `--wsEndpoint`. The path stays the default because it works with every client unchanged.

A request with an unknown or ended token gets a 404 that says nothing about other grants; a second connection with a live token gets a 409 saying the grant is in use.

### What a client sees

The client sees a browser with one default browser context whose pages are the grant's tabs, as targets of type `page`. Their frames on the grant's sites and their workers appear as the usual child targets. Nothing else is listed or attachable: not other tabs, not Loxel's windows, not frames on other sites.

Cross-site frames from sites outside the grant get no CDP session. Otherwise a client could embed a frameable site in an approved page and read the user's session there. Screenshots and coordinate clicks still reach such frames, since that is only what the user sees on screen, and that is accepted. Loxel resumes these frames itself when auto-attach pauses them at start, and detaches them, without telling the client.

### Commands

The endpoint lets through only commands on its list, by name ([browser-control-commands.ts](../src/electron/browser-control-commands.ts)). An unlisted command, including any that CDP adds later, is refused with an error naming Loxel. Commands that clients send on every connect but that Loxel can't honor are answered with a harmless success instead, so the clients keep working. By area:

- **Browser target**, answered by Loxel itself ([browser-control-session.ts](../src/electron/browser-control-session.ts)):
  - `Browser.getVersion`, and target discovery and auto-attach (flat sessions only), for the grant's targets only.
  - `Target.createTarget` opens a tab ([Starting](#starting)); `Target.closeTarget` closes the Loxel tab; `Target.getBrowserContexts` lists none but the default.
  - `Storage.getCookies` (Playwright's `context.cookies()`) answers with the grant's sites' cookies only; `Storage.setCookies` sets cookies only on them.
  - `Browser.setDownloadBehavior` succeeds and changes nothing; `Browser.close` ends the connection, never Loxel; `Target.activateTarget` and `Page.bringToFront` succeed without switching tabs.
  - Refused: creating or disposing browser contexts, attaching to the browser target (so Playwright's `newCDPSession()` isn't available), `Target.exposeDevToolsProtocol`, permission grants and every other browser-wide command.
- **Page**: the commands of `Page`, `Runtime`, `DOM`, `CSS`, `Input`, `Accessibility`, `Emulation`, `Log`, `Performance`, `Overlay`, `Debugger`, `Profiler` and their kin that drive and read the page and take screenshots. `Page.navigate` takes only web pages and `about:blank`. `Page.getNavigationHistory` blanks entries on other sites, since earlier URLs often carry tokens. Refused: `Page.captureSnapshot` (an MHTML archive holds every frame, other sites' included), `Page.setWebLifecycleState` and `Input.setIgnoreInputEvents` (it would lock the user out of the tab).
- **Network** and **Fetch**, for requests to the grant's sites. A request counts as another site's if any hop of its redirect chain is on one, since CDP keeps one request ID across redirects and an open redirect would otherwise hand over another site's response. Such requests are left out of events, bodies and interception: a page's no-cors requests carry other sites' cookies, and their responses are hidden from the page's own script. Another site's request that interception paused is let go on unseen, and interception can't send a request on to another site.
- **Cookies**: `Network.getCookies` answers with the grant's sites' cookies only, and writing or deleting cookies works only on those sites. Refused: `Network.getAllCookies`, `Network.clearBrowserCookies`, `Network.clearBrowserCache` and `Network.loadNetworkResource`.
- **Storage**: `Storage`, `IndexedDB`, `DOMStorage` and `CacheStorage` for the grant's sites' origins only. Other origins, and browser-wide clears and quota changes, are refused.

Downloads from a controlled tab go through Loxel's own download handling and Save dialog ([ELECTRON.md](ELECTRON.md#browser-panels)), so clients get no download events. Page dialogs (`alert()`, `confirm()`, `prompt()`) are Loxel's own panel dialogs, so a client sees no `Page.javascriptDialogOpening` and the page waits for the user.

**Input.** `Input` commands reach only the guest page. Chromium passes them through the same path as typed keys, which would reach the keybindings' interception ([KEYBINDINGS.md](KEYBINDINGS.md#shortcuts-inside-browser-panels)), so main marks the page while it dispatches a client's input and the interception skips it ([control-input.ts](../src/electron/control-input.ts)): a client's keys can't trigger Loxel's shortcuts.

**One client per tab.** A grant serves one WebSocket connection and a tab belongs to one grant, so each tab has one client. Everything a client sets lives on the tab's shared attachment until Loxel resets it (on a pause, a disconnect or the grant's end). Two clients on one tab would each see the other's events and paused requests, and a reset for one would wipe the other's state.

## Sharing the debugger with page freezing

Electron allows one debugger attachment per `webContents`, and the background-page budget uses it to freeze idle pages ([ELECTRON.md](ELECTRON.md#browser-panels), Budget). [guest-debugger.ts](../src/electron/guest-debugger.ts) shares the attachment between freezing and control: it attaches for the first user and detaches once neither holds it. Electron reports a detach Loxel asks for with the same synchronous `detach` event as one Chromium forces when a page closes, so the module marks its own; a tab whose attachment Chromium drops leaves its grant rather than attaching again.

The budget never freezes a controlled tab, since a frozen page stops answering the client, and never unloads one for memory, since unloading closes the client's page: measuring reports it `controlled`, and the plan leaves it out. A frozen page that a grant takes is woken first. The window also loads a tab a control request opens right away, even in the background or in a worktree that isn't shown, since a page normally loads only once its panel is first shown.

## Approval and indicator UI

### The approval bar

The approval bar uses the shared permission-prompt plumbing ([permission-prompts.ts](../src/electron/permission-prompts.ts) in main, [SitePermissionBar.tsx](../src/components/browser/SitePermissionBar.tsx) in the panel), like the site access, camera and notification prompts:

```
Terminal "pnpm dev" wants to control this tab on localhost (it will act with your logins on this site)  [Deny] [Allow ⌄]
```

- **Allow** grants this request only. **Always allow on <site>** is in Allow's menu, never a button of its own, and it is listed in Settings > Browser > Browser Control, where it can be revoked. This differs from the other prompts, whose Allow is saved and whose Allow this time is the one-off, so the bar uses SitePermissionBar's split Allow button.
- **Deny** answers the CLI with a refusal and saves nothing. Closing the bar is Deny.
- An incognito tab neither uses nor offers Always allow, since a saved Allow never carries over to incognito tabs.
- The bar names the terminal by the title its tab shows in the window, which the program in it can set, so it reads as the terminal's request, not as a verified identity. With no terminal ID, it says "A program outside Loxel".
- Like every prompt, it asks again under a new id whenever what it asks for changes (another terminal, another site), so an answer covers only what the user saw, and its buttons ignore clicks for a moment after it changes.
- A request in a tab the user isn't looking at, or in a window without focus, also goes to the notification center as the tab's notification; clicking it shows the tab.

### The indicator

A controlled tab shows, all drawn by Loxel outside the page:

- a colored frame around the panel,
- a bar under the toolbar: `Controlled by terminal "pnpm dev" · Stop`, with `no client connected` while the grant waits for one, `paused on another site` while paused, and a notice of a refused second connection until the user dismisses it,
- a badge on the tab.

The indicator stays visible when the page is in HTML fullscreen, drawn in the window's top layer as the fullscreen notice is ([ELECTRON.md](ELECTRON.md#browser-panels), Fullscreen and pointer lock notices). Tabs controlled through Always allow show the same indicator.

## The CLI

```
loxel --control [open flags] [--incognito] [--ws] <url>
loxel --control [--worktree <path>] [--focus | --no-focus] [--ws] --tab <tab>
```

`loxel --control <url>` opens the URL in a new tab with the open flags of a plain `loxel <url>`, and waits for the user's answer. Allow prints the endpoint (`--ws`: the WebSocket form) alone on stdout and exits 0. Deny, a timeout (5 minutes) or a refusal exits 1 with the reason. `--tab` asks for an open tab, matched by its title or URL as `--group` matches. A control request never enters the open inbox ([TERMINALS.md](TERMINALS.md#the-open-inbox)), since it needs an answer now. The CLI and server mechanics are in [TERMINALS.md](TERMINALS.md#the-loxel-cli).

## The `loxel` skill

The user-facing skill that teaches agents the CLI uses progressive disclosure: [skills/loxel/SKILL.md](../../../skills/loxel/SKILL.md) is a short index of what Loxel is, the terminal's environment and the most common commands, with [browser.md](../../../skills/loxel/browser.md) (opening pages and controlling a tab), [terminals.md](../../../skills/loxel/terminals.md) and [layout.md](../../../skills/loxel/layout.md) beside it. Each file stays self-contained, with no references to this repository, as every skill under `skills/` must be. Update `browser.md` when control's behavior changes.

## Open decisions

1. **MCP servers configured at launch.** Playwright MCP and chrome-devtools-mcp read their CDP endpoint once at launch (a flag, a config file, or for Playwright MCP the `PLAYWRIGHT_MCP_CDP_ENDPOINT` variable), never at runtime, and an agent starts them before any grant exists, so a per-grant endpoint means restarting them for each grant. One way out is an endpoint per terminal: Loxel puts it in each terminal's environment, it lists no tabs until the terminal holds a grant, and an MCP server reads it, Playwright MCP straight from its environment once Loxel also sets `PLAYWRIGHT_MCP_CDP_ENDPOINT`, chrome-devtools-mcp through an MCP config that refers to the variable. That changes the token from one per grant to one per terminal, and needs a port that survives Loxel restarts, since terminals do.
2. **Puppeteer clients.** Playwright is verified end to end against the real app. Puppeteer, chrome-devtools-mcp and agent-browser have their own connect handshakes (browser contexts, target discovery with filters), which the endpoint answers as Chromium does but which haven't been run against it yet.
3. **Several sessions per tab.** Playwright's `newCDPSession()` attaches to the browser target and then opens a second session on a page, which one shared attachment can't keep apart from the first. Supporting it means separate attachments per session, or fanning one out with each session's state tracked.
4. **Background tabs.** Loxel hides background tabs with `visibility`, so Chromium treats them as hidden: no animation frames, throttled timers, and screenshots that may not come back. Options: answer screenshots of a hidden tab with `webContents.capturePage(undefined, { stayHidden: true })`, or treat a controlled tab as visible while hidden.
5. **Page dialogs.** A client can't answer `alert()`, `confirm()` or `prompt()`; they wait for the user. Bridging Loxel's panel dialogs to `Page.javascriptDialogOpening` and `Page.handleJavaScriptDialog` for controlled tabs would let it.
6. **Other sites' requests.** Requests to other sites are left out of `Network` and `Fetch` entirely. A metadata-only view (URL, method, status, timing, no headers or bodies) would help debug an app that calls an API on another site.
7. **Tabs a client opens.** A tab a client opens on one of the grant's sites joins without a bar, matching tabs the controlled page opens and navigation within the grant's sites. The stricter alternative asks for every new tab, those the page opens included.
