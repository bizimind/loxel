# Plugins

How Loxel runs panels from folders on the user's computer without trusting them. Plugins are off by default and only run in the desktop app. How to write one, with the full manifest and SDK reference and samples, is in the public docs: [Build a plugin](../../site/src/content/docs/build-a-plugin.md), the [SDK reference](../../site/src/content/docs/plugin-sdk.md) and the [samples](../examples/plugins/README.md). [plugin-guide.test.ts](../src/plugins/plugin-guide.test.ts) fails when they miss an SDK call or a manifest in them is invalid.

## The parts

- **Manifest** ([manifest.ts](../src/plugins/manifest.ts)): `loxel-plugin.json` in the plugin's folder. The schema is strict, so a misspelled key is an error rather than something the user never hears about.
- **Registry** ([plugin-registry.ts](../src/electron/plugin-registry.ts)): the plugins the user added, in Electron main. It decides whether a plugin may run (`running`), and everything else asks it.
- **Session** ([plugin-session.ts](../src/electron/plugin-session.ts)): the browser session each plugin gets, which serves its files and blocks everything else. Files are read by [plugin-files.ts](../src/electron/plugin-files.ts), which expects links out, endless devices and pipes.
- **Calls** ([plugin-calls.ts](../src/electron/plugin-calls.ts)): what each SDK call takes, which permission it needs and what it does.
- **Wiring** ([plugins.ts](../src/electron/plugins.ts)): main's IPC with Loxel's windows and with plugin pages.
- **Data route** ([plugin-data-routes.ts](../src/server/plugin-data-routes.ts)): `POST /api/plugin-data`, the server's reads and program runs for plugins. Only the app can call it.
- **Window side**: the store ([plugins.ts](../src/store/plugins.ts)), the page pool ([PluginPagePool.tsx](../src/components/plugins/PluginPagePool.tsx)) and its memory budget ([plugin-page-budget.ts](../src/store/plugin-page-budget.ts)), the approval question ([plugin-approval.tsx](../src/lib/plugin-approval.tsx)) and Settings > Plugins.

## How a call travels

1. The page calls the SDK, which its preload ([plugin-preload.cjs](../src/electron/plugin-preload.cjs)) sends to main. The preload is not trusted.
2. Main finds the plugin by the page's **session**, never by anything the page says, and only answers the page's main frame.
3. Main asks the registry whether the plugin runs now, then checks the call's permission against what the user approved. Turning a plugin off or revoking its access therefore works on pages already open.
4. Main does the work, or asks the server. It names the worktree from what the **window** said the panel is about. A plugin can't name one, and the SDK never gives it an absolute path, which would give away the user's name. Errors it may see are `PluginError`s ([plugin-error.ts](../src/plugins/plugin-error.ts)), and any other reaches it only as a vague one.

A new SDK call is an entry in `PLUGIN_CALLS`. `plugin-calls.test.ts` fails until the entry has a case for when it is granted and one for when it is refused.

## Isolation

[plugin-isolation.test.ts](../src/electron/plugin-isolation.test.ts) runs these modules in real Electron with a hostile plugin. It also runs each leak in an unprotected page, to show that the test would notice it. It runs on macOS only, since CI's Linux machines lack Electron's libraries.

| A plugin could                                         | What stops it                                                                                                                         |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Request Loxel's server, the internet or local machines | The session's request filter cancels all but its own files, and the page's content security policy allows nothing else                |
| Read another plugin's files or data                    | Each session serves one plugin's folder. Links out of the folder are refused                                                          |
| Navigate away, open a window, save a file              | Main refuses each                                                                                                                     |
| Send data in a WebRTC connection or its server names   | The preload removes WebRTC from every frame before scripts run                                                                        |
| Reach into a blank frame for its WebRTC                | The policy's `sandbox` leaves the page no origin, so every frame is foreign to it                                                     |
| Send data in host names with `dns-prefetch`            | The renderer runs with Blink's DNS prefetching off. The request filter, the policy, a proxy and offline mode don't stop those lookups |
| Use the camera, clipboard, location and so on          | The session denies every permission                                                                                                   |

A page without an origin has no `localStorage` or IndexedDB, which is why the SDK has its own storage ([plugin-storage.ts](../src/electron/plugin-storage.ts)).

`will-attach-webview` in [main.ts](../src/electron/main.ts) sends a `loxel-plugin:` webview to `attachPluginWebview` and every other one to the browser panels' `secureWebviewAttach`, so neither path loosens the other. The webview's `partition` attribute only carries the window's name for the page. Main replaces it with the plugin's own.

## Permissions

[permissions.ts](../src/plugins/permissions.ts) holds what a plugin can ask for, in the manifest's `permissions`.

- **Approval.** A plugin runs once the user approved everything it asks for. The window sends back the permissions it showed, and main refuses them if the manifest asks for something else by then.
- **Changes.** Main reads the manifest again each time a page loads. If it asks for more, the plugin stops until the user answers. What it no longer asks for is dropped from the approval, so asking for it again later is a new question.
- **Storage.** Main keeps approvals with the plugins, encrypted with `safeStorage` in its data directory. The CLI, the generic store route and programs in a terminal can't write them.
- **Files** are read inside the panel's worktree, links followed. Git's own data and the project's other worktrees are refused.
- **Hosts** are exact names, over https on the standard port. Every redirect is checked too ([plugin-request.ts](../src/electron/plugin-request.ts)).
- **Links** are a permission because an address can carry data out. They open only right after the user clicked or typed in the page.

### Programs

`programs` names programs the plugin can run, with any arguments, in the panel's worktree (`loxel.run`). This is the line between two kinds of plugin: one without it stays in the sandbox, and one with it can do whatever the user can with those programs. The approval question says so, in one warning that replaces the others.

The permission is per program and not per command on purpose. A list of exact commands grows with the plugin until nobody can judge it, and arguments are rarely a real limit: `gh` alone can write, print tokens and run other programs.

Loxel runs a program by name without a shell, never one from the worktree, and stops it, with what it started, after 30 seconds or 5 MB of output. These limits keep Loxel working. They don't make a program safe.

## Panels

A panel's key, `plugin:<plugin>/<panel>` (`PluginPanelKey`), is its id as a toolbar item, its action id and what saved layouts hold.

- **Places.** `editor` panels are tabs of one shared type, `plugin`. `left`, `bottom` and `right` panels join the tool zones and the app panel column as items of their own. A tab, toolbar item or shortcut stays where it is when its plugin is turned off, and shows [PluginPlaceholder.tsx](../src/components/plugins/PluginPlaceholder.tsx) until it runs again.
- **What a panel is about.** A tab and a `left` panel belong to a worktree, a `bottom` panel to a project and a `right` panel to the app. The last two follow the worktree the window shows.
- **Pages** load when their panel is first shown, and live in the window's page pool, so a worktree switch doesn't reload them. Hidden pages together stay within `HIDDEN_PAGES_BUDGET_KB`. The one hidden longest is unloaded first and loads again when shown.
