# Browser Control Specification

How coding agents, and any other program run in a terminal, control Loxel's browser panels through a standard Chrome DevTools Protocol (CDP) endpoint, with the user's approval for each tab and site. This is a design for review: nothing in it is implemented yet. [Open decisions](#open-decisions) lists what is still undecided.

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

Loxel has no concept of an agent: agents are programs that run in its terminals. So this design names things after control and terminals. A terminal asks for control, the user grants it, and the grant belongs to that terminal.

Browser extensions that drive the user's browser are not an option: Electron gives extensions no native messaging, no `chrome.debugger` and no tab groups.

## Background

Each browser panel is an Electron `<webview>`, a guest page with its own `webContents` ([ELECTRON.md](ELECTRON.md#browser-panels)). Main can speak CDP to a guest through `webContents.debugger`, and already does: [browser-page-lifecycle.ts](../src/electron/browser-page-lifecycle.ts) attaches it to freeze an idle background page and detaches it on resume.

Chromium's own remote debugging port is not the answer. The packaged app accepts `--remote-debugging-port`, but the single-instance lock means Loxel must be quit and relaunched with the flag, and the port gives any local process Loxel's own windows and every cookie in the browser profile. On that port, panels are targets of type `webview` beside Loxel's window, of type `page`. Playwright's `connectOverCDP` lists only `page` targets, so a Playwright-based tool drives Loxel's own UI, not the panel.

### Manual option today

Until browser control ships, a user can experiment by relaunching Loxel with the flag (`open -a Loxel --args --remote-debugging-port=9222`) and putting a small proxy in front of the port. The proxy relabels `webview` targets as `page`, and hides and refuses every other target. A prototype made stock Playwright work against a browser panel this way: role-based clicks, the aria snapshot and screenshots all worked. It filters nothing else, so while the port is open any local process can read every cookie in the profile and drive Loxel's own windows. It is for a short experiment only, followed by a normal relaunch. Browser control replaces it, and the packaged app then refuses the flag ([Threat model](#threat-model)).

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

- **The CLI** asks for control of a tab and waits for the user's answer. It reaches the server over the CLI socket, like every other `loxel` command ([TERMINALS.md](TERMINALS.md#the-loxel-cli)).
- **The server** relays the request to the window that shows (or will show) the tab, and the answer back to the CLI. It holds no grants.
- **The window** opens the tab when needed, shows the approval bar and the control indicator, and passes the user's answer to main.
- **Main** owns the grants, the debugger attachment of each controlled page, and the endpoint: a CDP server on `127.0.0.1` that answers browser-level commands itself and forwards page-level commands to the approved guests, after filtering them.

There is never a global remote-debugging port. Main has no browser-wide CDP session to leak: the endpoint's "browser" is played by Loxel.

## Threat model

Browser control guards against a program the user runs, typically a coding agent, reaching more of the user's browser than the user approved, or acting without the user seeing it. It does not try to stop malware that already runs as the user, which has other ways in. It must still never hand such a process a logged-in session the user hasn't approved for control. That rests on two protections outside the endpoint, which browser control requires:

- **Cookies encrypted at rest.** The browser profile's cookies are encrypted under a key in the user's login keychain (Electron's cookie encryption), so a process can't read them from disk without a keychain prompt.
- **No remote debugging switches.** The packaged app refuses `--remote-debugging-port` and `--remote-debugging-pipe`, as Chrome refuses them for its default profile, so a process can't quit Loxel and relaunch it with a debugging port.

With those, what a grant newly exposes is the user's logged-in session on the granted sites, in the granted tabs: the client can read the pages, act as the user there and read those sites' cookies. Everything else keeps a grant to exactly that:

- **Who can get a grant.** Only the user, by answering the approval bar. The endpoint is handed out only over the CLI socket, which only the user's own account can open, and only after Allow. The terminal ID the CLI sends can't be verified (any local process can claim one), so it is a hint shown in the prompt, never a credential.
- **Who can use a grant.** A client holding the grant's secret token, one connection at a time: a second connection while one is open is refused, and the grant's indicator says so ([The indicator](#the-indicator)). The token is a bearer credential for the grant's lifetime. It can show up where the user's other processes can read it (a client's command line, its logs), and such a process can then use the grant while no other client is connected. What it reaches is still only what the user approved, shown by the indicator and ended by Stop. Clients that take the token from the environment or a header keep it out of command lines. The endpoint listens on `127.0.0.1` only, and refuses requests whose `Host` isn't a loopback name (DNS rebinding) and requests that carry an `Origin` header (web pages), as Chrome's own debugging port does.
- **What a grant reaches.** Its tabs on its sites, their frames and workers on those sites, and nothing beyond: not other tabs (not even their URLs), not Loxel's own windows, not other sites' cookies, storage or responses, and not browser-wide settings. See [The endpoint](#the-endpoint).
- **What the user sees.** A controlled tab always shows Loxel's indicator, drawn outside the page so the page can't hide or fake it, with a Stop button.
- **Saved decisions.** "Always allow" decisions skip the bar, so they are kept where only Loxel can write them: encrypted with Loxel's secret storage ([STATE_AND_STORAGE.md](STATE_AND_STORAGE.md#secrets)), not in the plain settings other site decisions use.

A client can't approve its own request. The approval bar is part of Loxel's window, which the endpoint never exposes, and input sent to a controlled page never reaches Loxel's keybindings ([Commands](#commands)).

## Grants

A grant is what one terminal may control: a secret token, a set of tabs, and a set of approved sites. It starts with one tab on one site; each further tab and site joins it only through the user's approval or the [inheritance](#inheriting) rule below.

**Site** means the scheme plus the registrable domain (eTLD+1), as Chromium defines same-site. `https://app.example.com` and `https://example.com` are one site, `localhost` on any port is one site, and `http://localhost` and `https://localhost` are two. Loxel's other site decisions are kept by origin; control uses the wider site because a logged-in session usually spans subdomains, and a dev server's frontend and API usually sit on different ports.

### Starting

A grant starts when the user answers Allow on a tab's approval bar, for:

- a tab the CLI opens for `loxel --control <url>`,
- an existing tab the CLI names (`loxel --control --tab <tab>`),
- incognito tabs too: all incognito tabs share one session while any is open, so they may hold logins.

A client can open more tabs through the endpoint (`Target.createTarget`). Each opens as a background tab next to the grant's first tab. A tab on one of the grant's sites joins at once, as one the controlled page opens does ([Inheriting](#inheriting)): the client could open it by clicking a link anyway. A tab on another site shows the approval bar and joins once approved; until then the command waits for the answer. Deny, or no answer within 2 minutes (under Puppeteer's default 3-minute protocol timeout), withdraws the bar, makes the command fail and closes the tab.

A tab belongs to at most one grant. Asking for a tab another grant holds is refused, naming the terminal that holds it, even under Always allow.

"Always allow on <site>" answers later requests for that site without the bar: a new grant, or a tab joining one, still with the indicator.

### Inheriting

A new tab that a controlled tab opens (`target="_blank"`, a link opened in a new tab) joins its grant when it opens on one of the grant's sites. One on another site opens normally and asks before it joins.

A popup window (`window.open` with window features) is a child window of Loxel's window with no toolbar or tab ([ELECTRON.md](ELECTRON.md#browser-panels), New tabs), so it has nowhere to show the indicator. Popups are never exposed to the client and stay with the user, which also keeps sign-in flows in the user's hands.

### Pausing on another site

When a controlled tab's main frame starts navigating to a site the grant doesn't cover (back/forward-cache restores included), control pauses before the new document can be read or acted on, and the approval bar asks about the new site. Allow adds the site to the grant and resumes. Deny leaves the tab paused until it returns to an approved site or the grant ends. Returning to an approved site resumes without asking.

Pausing is a hard stop, not just a filter on later commands. Some CDP state a client leaves on a tab outlives a navigation and would act in the new site's document: scripts to evaluate on every new document, bindings, request interception and extra headers. So when control pauses, Loxel relays no commands or events for the tab until control resumes, and clears the client's state on the tab before the new site's document commits. The client shares the tab's one debugger attachment ([below](#sharing-the-debugger-with-page-freezing)) and has no session of its own to end, so clearing means main detaches that attachment and attaches it again. How the client sees the pause is an [open decision](#open-decisions).

### Ending

A grant ends when:

- no client has been connected for 10 minutes, counted from Allow and from each disconnect,
- the terminal it belongs to ends,
- the user presses Stop on the indicator, or revokes its site's Always allow in Settings,
- its last tab closes, including from the client (`Target.closeTarget` closes the Loxel tab),
- Loxel quits or restarts, or the window holding its tabs reloads.

Ending detaches and reattaches each tab's debugger as a pause does, which undoes what the client set on the pages (emulation, interception, injected scripts), closes the connection and invalidates the token. A client may disconnect and connect again with the same token while the grant lives, as MCP servers and CLI daemons do after an idle timeout or a dropped connection. Each disconnect resets the grant's tabs the same way, so requests the client was intercepting are released rather than left waiting, and the next connection starts clean. A grant asked for from outside a Loxel terminal has no terminal to end with, so it ends by the other rules. Grants are never saved to disk.

## The endpoint

### Shape

Main runs one CDP server for all grants, on a random port on `127.0.0.1`. Each grant's token is part of every URL:

- `http://127.0.0.1:<port>/<token>/` is the HTTP endpoint. `json/version`, `json/list` and `json/protocol` under it answer as Chromium's do, listing only the grant's tabs. Playwright and Puppeteer 25.13 and later append `json/version` to the path they're given, so the token survives. Older Puppeteer resolves `json/version` from the host's root and needs the WebSocket URL.
- `ws://127.0.0.1:<port>/<token>/devtools/browser/<id>` is the browser WebSocket that `json/version` names.

The token sits in the URL path so that the endpoint is one string to paste into any tool. The endpoint also accepts the token as an `Authorization: Bearer <token>` header, which keeps it out of URLs and so out of most logs. Most clients in the [Goal](#goal) table can send one, each spelling the option differently; chrome-devtools-mcp sends headers only with `--wsEndpoint`. The path stays the default because it works with every client unchanged.

A request with an unknown or ended token gets a 404 that says nothing about other grants; a second connection with a live token gets an error saying the grant is in use.

### What a client sees

The client sees a browser with one default browser context whose pages are the grant's tabs, as targets of type `page`. Their frames on the grant's sites and their workers appear as the usual child targets. Nothing else is listed or attachable: not other tabs, not Loxel's windows, not frames on other sites.

Cross-site frames from sites outside the grant get no CDP session. Otherwise a client could embed a frameable site in an approved page and read the user's session there. Screenshots and coordinate clicks still reach such frames, since that is only what the user sees on screen, and that is accepted. Loxel resumes these frames itself when auto-attach pauses them at start, without telling the client.

### Commands

The endpoint lets through only commands on its list, by name. An unlisted command, including any that CDP adds later, is refused with an error naming Loxel. Commands that clients send on every connect but that Loxel can't honor are answered with a harmless success instead, so the clients keep working. By area:

- **Browser target**, answered by Loxel itself:
  - `Browser.getVersion`, and target discovery and auto-attach, for the grant's targets only.
  - `Target.createTarget` opens a tab, asking first for a site outside the grant ([Starting](#starting)); `Target.closeTarget` closes the Loxel tab; `Target.getBrowserContexts` lists only the default context.
  - `Browser.setDownloadBehavior` succeeds and changes nothing; `Browser.close` ends the connection, never Loxel; `Page.bringToFront` and `Target.activateTarget` succeed without switching tabs.
  - Refused: creating or disposing browser contexts, attaching to the browser target, `Target.exposeDevToolsProtocol`, permission grants (`Browser.grantPermissions`, `Browser.setPermission`) and every other browser-wide command.
- **Page**: the commands of `Page`, `Runtime`, `DOM`, `CSS`, `Input`, `Accessibility`, `Emulation`, `Log`, `Performance` and `Overlay` that drive and read the page and take screenshots. `Page.getNavigationHistory` lists only entries on the grant's sites, since earlier URLs on other sites often carry tokens. Refused: `Page.captureSnapshot` (an MHTML archive holds every frame, other sites' included), `Page.setWebLifecycleState` and `Page.setDownloadBehavior`.
- **Network** and **Fetch**, for requests to the grant's sites. A request counts as another site's if any hop of its redirect chain is on one, since CDP keeps one request ID across redirects and an open redirect would otherwise hand over another site's response. Such requests are left out of events, bodies and interception: a page's no-cors requests carry other sites' cookies, and their responses are hidden from the page's own script. Interception can't redirect a request to another site (`Fetch.continueRequest` with a URL off the grant's sites is refused).
- **Cookies**: `Network.getCookies` and `Storage.getCookies` (which Playwright's `context.cookies()` uses) answer with the grant's sites' cookies only, whatever they ask for. Writing or deleting cookies works only on the grant's sites. Refused: `Network.getAllCookies`, `Network.clearBrowserCookies`, `Network.clearBrowserCache` and `Network.loadNetworkResource`.
- **Storage**: `Storage`, `IndexedDB`, `DOMStorage` and `CacheStorage` for the grant's sites' origins only. Other origins, and browser-wide clears and quota changes, are refused.

Downloads from a controlled tab go through Loxel's own download handling and Save dialog ([ELECTRON.md](ELECTRON.md#browser-panels)), so clients get no download events.

**Input.** Commands like `Input.dispatchKeyEvent` reach only the guest page. Main also keeps them from Loxel's own keybindings: a key it dispatches for a client never counts as a key typed in the panel, so it can't trigger a shortcut (keystroke forwarding is in [KEYBINDINGS.md](KEYBINDINGS.md#shortcuts-inside-browser-panels)).

**Fullscreen.** A client can give the page the user activation that `requestFullscreen()` needs, and a fullscreen page covers the panel's toolbar. So the indicator stays visible in fullscreen, drawn in the window's top layer as the fullscreen notice is ([ELECTRON.md](ELECTRON.md#browser-panels), Fullscreen and pointer lock notices).

**One client per tab.** A grant serves one WebSocket connection and a tab belongs to one grant, so each tab has one client. Everything a client sets lives on the tab's shared attachment until Loxel resets it (on a pause, a disconnect or the grant's end). Two clients on one tab would each see the other's events and paused requests, and a reset for one would wipe the other's state.

## Sharing the debugger with page freezing

Electron allows one debugger attachment per `webContents`, and the background-page budget already uses it to freeze idle pages ([ELECTRON.md](ELECTRON.md#browser-panels), Budget): it attaches to freeze and detaches on resume. With control, each guest's attachment is shared, and it detaches only once neither freezing nor a grant needs it. Resuming a page detaches only if no grant holds it.

The budget never freezes a controlled tab, since a frozen page stops answering the client, and never unloads one for memory, since unloading closes the client's page. The 100-page backstop unloads controlled tabs last.

## Approval and indicator UI

### The approval bar

The approval bar uses the shared permission-prompt plumbing ([permission-prompts.ts](../src/electron/permission-prompts.ts) in main, [SitePermissionBar.tsx](../src/components/browser/SitePermissionBar.tsx) in the panel), like the site access, camera and notification prompts:

```
Terminal "pnpm dev" wants to control this tab on localhost (it will act with your logins on this site)  [Deny] [Allow ⌄]
```

- **Allow** grants this request only. **Always allow on <site>** is in Allow's menu, never a button of its own, and it is listed in Settings > Browser, where it can be revoked. This differs from the other prompts, whose Allow is saved and whose Allow this time is the one-off, so the bar needs a variant with a split Allow button.
- **Deny** answers the CLI with a refusal and saves nothing. Closing the bar is Deny.
- An incognito tab neither uses nor offers Always allow, since a saved Allow never carries over to incognito tabs.
- The bar names the terminal by the title its tab shows, which the program in it can set, so it reads as the terminal's request, not as a verified identity. With no terminal ID, it says "A program outside Loxel".
- Like every prompt, it asks again under a new id whenever what it asks for changes (another terminal, another site), so an answer covers only what the user saw, and its buttons ignore clicks for a moment after it changes.
- A request for a tab the user isn't looking at also raises a notification, which shows the tab when clicked.

### The indicator

A controlled tab shows, all drawn by Loxel outside the page:

- a colored frame around the panel,
- a bar under the toolbar: `Controlled by terminal "pnpm dev" · Stop`,
- a badge on the tab.

The bar also shows whether a client is connected: `Controlled by terminal "pnpm dev" · no client connected · Stop` while the grant waits for one. A refused second connection shows as a notice in the bar of each of the grant's tabs until the user dismisses it. A paused tab shows the indicator as paused, with the approval bar for the new site. Tabs controlled through Always allow show the same indicator.

## The CLI

```
loxel --control [open flags] <url>       # open a tab, ask, print the endpoint
loxel --control --tab <tab>              # ask for an existing tab
```

- `loxel --control <url>` opens the URL in a new tab, with the open flags of a plain `loxel <url>` (worktree, split, focus), and the tab shows the approval bar. The CLI waits for the answer.
- Allow prints the endpoint on stdout and exits 0. Deny exits non-zero with a message saying the user declined; the CLI doesn't retry. A request left unanswered for 5 minutes is withdrawn, and the CLI exits non-zero saying so.
- The request carries the terminal's `LOXEL_TERMINAL_ID` as the hint the bar shows, and the grant ends with that terminal.
- A control request never enters the open inbox ([TERMINALS.md](TERMINALS.md#the-open-inbox)), since it needs an answer now: with no window, the CLI waits for one as other opens do, then fails.
- Asking for an existing tab works the same way. How `--tab` names a tab is an [open decision](#open-decisions).

The server gains one CLI route for this, served to the `cli` principal ([ARCHITECTURE.md](ARCHITECTURE.md#request-admission)), which holds the CLI's request open until the window answers.

## The `loxel` skill

The user-facing skill that teaches agents the CLI, [skills/loxel/SKILL.md](../../../skills/loxel/SKILL.md), is a single file of over a hundred lines. Browser control adds a workflow of its own, so the skill moves to progressive disclosure when browser control ships:

- `SKILL.md` becomes a short index: what Loxel is, the terminal's environment, the most common commands, and links to the files below.
- `browser.md`: opening pages, asking for control, connecting a CDP tool with the printed endpoint, what a pause and a refusal mean, and what not to retry.
- `terminals.md` and `layout.md`: the current terminal and layout-flag sections, moved.

Each file stays self-contained, with no references to this repository, as every skill under `skills/` must be. The skill isn't restructured until browser control exists.

## Open decisions

1. **CLI flag and tab identity.** `loxel --control` is the default. Open: whether it should be a subcommand (`loxel browser control <url>`), how `--tab` names an existing tab (its title as `--group` matches, its URL, or an ID Loxel shows), and whether the CLI prints the WebSocket form for Puppeteer before 25.13 on request (`--ws`) or always prints both.
2. **The user acting in a controlled tab.** Options: both act at once, with the indicator as the only signal (the default); the user's input pauses control until they press Resume; or the tab ignores the user's input while controlled. The first is simplest and lets the user help, for example by solving a CAPTCHA or signing in.
3. **Background tabs.** Loxel hides background tabs with `visibility`, so Chromium treats them as hidden: no animation frames, throttled timers, and screenshots that may never come back. Not yet verified. Options: answer screenshots of a hidden tab with `webContents.capturePage(undefined, { stayHidden: true })` and leave other throttling as is, or treat a controlled tab as visible while hidden.
4. **Puppeteer clients.** Not yet verified. Puppeteer and chrome-devtools-mcp have their own connect handshake (browser contexts, target discovery with filters), which the endpoint must answer as Chromium does. Verify with chrome-devtools-mcp, the Puppeteer library and agent-browser before shipping.
5. **How a client sees a pause.** Either the endpoint reports the tab's target detached and attaches it again once approved (simple and clearly safe, but Playwright treats the detach as a closed page and sees the tab come back as a new one), or it keeps the target attached and holds the client's commands while main resets the attachment (seamless, but the client's enabled domains and scripts are silently gone afterwards).
6. **Page dialogs.** Loxel's webview preload replaces `alert()`, `confirm()` and `prompt()` with its own panel dialogs, so CDP's `Page.javascriptDialogOpening` never fires and a client can't answer a dialog: the page waits on the user. Options: bridge Loxel's dialogs to those events and to `Page.handleJavaScriptDialog` for controlled tabs, or leave dialogs to the user.
7. **Other sites' requests.** The default leaves requests to other sites out of `Network` and `Fetch` entirely. A metadata-only view (URL, method, status, timing, no headers or bodies) would help debug an app that calls an API on another site.
8. **Registrable domains.** Grouping by eTLD+1 needs the Public Suffix List. Chromium has one but Electron doesn't expose it, so Loxel needs its own copy, either the list itself or a library that bundles it, which goes through the usual dependency and license review. Keeping it current is part of the choice.
9. **Behavior to verify before building.** Whether `Input` commands through `webContents.debugger` reach Electron's `before-input-event` (and so Loxel's keystroke forwarding), which decides how main keeps them from the keybindings and whether they count as user activation for the popup blocker ([user-activation.ts](../src/electron/user-activation.ts)), which lets a page open a tab; and whether every cross-site frame in a guest is out of process, which the frame rule relies on.
10. **The WebSocket server in main.** Electron's main process has Node's HTTP server but no WebSocket server: a small dependency or a minimal implementation of the protocol's text frames.
11. **Tabs a client opens.** A tab a client opens on one of the grant's sites joins without a bar, matching tabs the controlled page opens and navigation within the grant's sites. The stricter alternative asks for every new tab, those the page opens included, so the user sees each tab the client drives join.
12. **MCP servers configured at launch.** Playwright MCP and chrome-devtools-mcp read their CDP endpoint once at launch (a flag, a config file, or for Playwright MCP the `PLAYWRIGHT_MCP_CDP_ENDPOINT` variable), never at runtime, and an agent starts them before any grant exists, so a per-grant endpoint means restarting them for each grant. One way out is an endpoint per terminal: Loxel puts it in each terminal's environment (for example `LOXEL_BROWSER_ENDPOINT`), it lists no tabs until the terminal holds a grant, and an MCP server reads it: Playwright MCP straight from its environment once Loxel also sets `PLAYWRIGHT_MCP_CDP_ENDPOINT`, chrome-devtools-mcp through an MCP config that refers to the variable. That changes the token from one per grant to one per terminal.
