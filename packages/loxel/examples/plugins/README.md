# Loxel plugins

A plugin adds panels to Loxel. It is a folder with a manifest, `loxel-plugin.json`, and ordinary HTML, CSS and JavaScript. There is no build step and nothing to install.

Plugins are an early prototype. They are off until you turn them on, work only in the desktop app, and what is described here can still change.

- [Samples](#samples)
- [Your first plugin](#your-first-plugin)
- [How a plugin works](#how-a-plugin-works)
- [The manifest](#the-manifest)
- [Permissions](#permissions)
- [The SDK](#the-sdk)
- [Matching Loxel's look](#matching-loxels-look)
- [What a page can and can't do](#what-a-page-can-and-cant-do)
- [Reloading and finding mistakes](#reloading-and-finding-mistakes)
- [Limits](#limits)

## Samples

Each folder here is a complete plugin. Start with the first.

| Sample                           | Where it sits        | Asks for     | Shows                                                   |
| -------------------------------- | -------------------- | ------------ | ------------------------------------------------------- |
| [hello](hello)                   | A tab                | Nothing      | The worktree's name, the theme, and keeping data        |
| [recent-commits](recent-commits) | The bottom           | Reading Git  | Reading the repository, and following the open worktree |
| [github-status](github-status)   | The right edge       | One website  | Requests, and opening links                             |
| [github](github)                 | Left side, and a tab | Running `gh` | Two panels working together, and running a program      |

To try one:

1. Open Settings > Plugins and turn plugins on.
2. Choose **Add Plugin From Folder** and pick the sample's folder.
3. Read what it asks for, and choose **Allow**.
4. Open its panel from its button, or from the command palette by the panel's name. Panels that open as a tab have no button, so use the palette for those.

## Your first plugin

Make a folder with these three files.

`loxel-plugin.json`:

```json
{
  "id": "my-plugin",
  "name": "My Plugin",
  "version": "1.0.0",
  "minLoxelVersion": "0.1.451",
  "panels": [{ "id": "main", "title": "My Panel", "place": "editor", "page": "index.html" }]
}
```

`index.html`:

```html
<!doctype html>
<meta charset="utf-8" />
<h1 id="title"></h1>
<script type="module" src="./index.js"></script>
```

`index.js`:

```js
loxel.onContext(({ worktree }) => {
  document.getElementById("title").textContent = worktree?.name ?? "No worktree";
});
```

Add the folder in Settings > Plugins, then run **My Plugin: My Panel** from the command palette.

For completion and type checks in your editor, copy [`loxel-plugin.d.ts`](../../src/plugins/loxel-plugin.d.ts) into the folder and start your script with:

```js
// @ts-check
/// <reference path="./loxel-plugin.d.ts" />
```

## How a plugin works

Each panel is a web page in a sandbox. By itself the page reaches nothing: not your files, not the internet, not Loxel and not other plugins. Everything else goes through one global object, `loxel`:

1. The manifest says what the plugin needs.
2. You see that list once, and allow it or not. Until then none of the plugin's code runs.
3. The page calls `loxel`, for example `loxel.git.status()`.
4. Loxel checks the call against what you allowed, does the work itself, and returns only the result.

Calls about a worktree are always about the panel's own worktree. A plugin can't name another one, and the SDK never gives it a full path on your computer.

If the manifest later asks for more, the plugin stops until you answer again. What it stops asking for is taken away, so asking for it again is a new question.

## The manifest

```json
{
  "id": "team-board",
  "name": "Team Board",
  "version": "1.0.0",
  "minLoxelVersion": "0.1.451",
  "panels": [
    { "id": "list", "title": "Board", "icon": "list", "place": "left", "page": "list.html" },
    { "id": "card", "title": "Card", "place": "editor", "page": "card.html" }
  ],
  "permissions": {
    "read": ["git"],
    "hosts": ["api.example.com"],
    "links": ["example.com"],
    "programs": ["gh"]
  }
}
```

| Key               | Needed | What it is                                                                                                                             |
| ----------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `id`              | Yes    | Lowercase letters, digits and dashes, starting with a letter, 40 at most. Two added plugins can't share one, and it can't change later |
| `name`            | Yes    | Up to 40 characters                                                                                                                    |
| `version`         | Yes    | Like `1.2.3`                                                                                                                           |
| `minLoxelVersion` | Yes    | The oldest Loxel it works with, like `0.1.451`                                                                                         |
| `panels`          | Yes    | One to eight panels                                                                                                                    |
| `permissions`     | No     | What it asks for. Left out, it asks for nothing                                                                                        |

A key Loxel doesn't know is an error, so a typo never passes unnoticed.

Each panel:

| Key     | Needed | What it is                                                                                                  |
| ------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| `id`    | Yes    | Unique in the plugin, with the same rules as the plugin's `id`                                              |
| `title` | Yes    | Shown in the panel's header or tab, up to 40 characters                                                     |
| `place` | Yes    | Where it sits, see below                                                                                    |
| `page`  | Yes    | Its `.html` file, by path from the plugin's folder                                                          |
| `icon`  | No     | `puzzle` (the default), `git-pull-request`, `circle-dot`, `list`, `chart`, `activity`, `calendar` or `book` |

Where a panel sits also decides which worktree it is about:

| `place`  | Where                    | Which worktree                                                |
| -------- | ------------------------ | ------------------------------------------------------------- |
| `editor` | A tab among your editors | The one it was opened in                                      |
| `left`   | Beside the editor area   | Its own: each worktree has its own page                       |
| `bottom` | Under the editor area    | The open one. The project's worktrees share one page          |
| `right`  | The window's right edge  | The open one, or none. There is one page for the whole window |

A page loads when its panel is first shown, and stays loaded while you switch worktrees. Pages hidden for long can be unloaded to save memory, and load again when shown. Keep anything that matters in `loxel.storage`.

## Permissions

| Permission                     | Lets the plugin                                                                 | Used by                                |
| ------------------------------ | ------------------------------------------------------------------------------- | -------------------------------------- |
| `"read": ["worktrees"]`        | See the names and branches of all your worktrees                                | `loxel.worktrees.list`                 |
| `"read": ["git"]`              | Read its worktree's Git status and history                                      | `loxel.git.status`, `loxel.git.log`    |
| `"read": ["files"]`            | Read any file in its worktree, also secrets such as `.env`                      | `loxel.files.read`, `loxel.files.list` |
| `"hosts": ["api.example.com"]` | Exchange data with these websites                                               | `loxel.request`                        |
| `"links": ["example.com"]`     | Open pages on these websites in a browser tab, right after a click or key press | `loxel.openLink`                       |
| `"programs": ["gh"]`           | Run these programs on your computer, **outside the sandbox**                    | `loxel.run`                            |

Hosts and links are exact names, without `https://`, a port or a wildcard. `example.com` doesn't include `www.example.com`. Names on your own computer or network aren't accepted.

`programs` is different from the rest. Loxel limits everything else a plugin does, but not what a program does once it runs: with `gh`, a plugin can do anything you can do with `gh`. The question you get says so. Ask for it only when nothing else will do, since people will rightly hesitate.

Every plugin, whatever it asks for, can see the name, branch and project of its panel's worktree, and can keep data of its own.

## The SDK

Everything is on the global `loxel`. Calls return promises, and reject with an `Error` whose message says what went wrong, which you can show as it is. The exact types are in [`loxel-plugin.d.ts`](../../src/plugins/loxel-plugin.d.ts).

### `loxel.onContext(callback)`

Calls `callback` now, and again each time something changes: the worktree, its branch, the theme, or what the panel was opened with. Returns a function that stops it.

```js
loxel.onContext(({ worktree, theme, input }) => {
  worktree; // { name: "fix-login", branch: "fix/login", project: "shop" }, or null
  theme; // { type: "dark", values: { background: "#131313", ... } }
  input; // what openPanel was given, or null
});
```

It is also called for changes you may not care about. Compare before loading data again, as [recent-commits](recent-commits/index.js) does.

### `loxel.openPanel(panelId, input?)`

Opens another of the plugin's panels. It works only right after the user clicked or pressed a key in the page. A tab gets `input` in its context and keeps it after a restart. Each `editor` panel has one tab per worktree, so opening it again replaces `input`. Other places ignore `input`.

```js
row.addEventListener("click", () => loxel.openPanel("card", { number: 12 }));
```

### `loxel.storage`

The plugin's own data: any JSON values, shared by all its panels and kept until the plugin is removed. A key that was never set gives `null`.

```js
await loxel.storage.set("filter", { state: "open" });
const filter = await loxel.storage.get("filter");
await loxel.storage.remove("filter");
```

### `loxel.worktrees.list()`

Needs `read: ["worktrees"]`.

```js
const worktrees = await loxel.worktrees.list();
// [{ name: "fix-login", branch: "fix/login", project: "shop" }, ...]
```

### `loxel.git.status()` and `loxel.git.log({ limit? })`

Need `read: ["git"]`. `limit` is 50 unless you say otherwise, and 200 at most.

```js
const { branch, ahead, behind, staged, unstaged, untracked } = await loxel.git.status();
// staged and unstaged: [{ path: "src/app.ts", status: "M" }, ...], untracked: ["new.txt", ...]
const commits = await loxel.git.log({ limit: 10 });
// [{ hash, message, author, date }, ...]
```

### `loxel.files.read(path)` and `loxel.files.list(path?)`

Need `read: ["files"]`. Paths start at the worktree's root. Text files only. Git's own data, files outside the worktree (also through links) and the project's other worktrees are refused.

```js
const text = await loxel.files.read("package.json");
const entries = await loxel.files.list("src"); // [{ name: "app.ts", type: "file" }, ...]
```

### `loxel.request(url, { method?, headers?, body? })`

Needs the website in `hosts`. Use it instead of `fetch`, which reaches only the plugin's own files. It sends `GET` or `POST` over https, without cookies, and `body` is text. A redirect works only if it leads to an allowed host. A status such as 404 doesn't reject, so check it.

```js
const { status, headers, body } = await loxel.request("https://api.example.com/cards");
if (status === 200) render(JSON.parse(body));
```

### `loxel.openLink(url)`

Needs the website in `links`. Opens an https page in a browser tab. It works only right after the user clicked or pressed a key in the page.

```js
button.addEventListener("click", () => loxel.openLink("https://example.com/cards/12"));
```

### `loxel.run(program, args?)`

Needs the program in `programs`. Runs it in the panel's worktree and waits for it to end. There is no shell, so each argument arrives as it is, with no quoting, and pipes or `*` don't work. A program that fails doesn't reject, so check `exitCode`.

```js
const { exitCode, stdout, stderr } = await loxel.run("gh", ["pr", "list", "--json", "title"]);
if (exitCode !== 0) throw new Error(stderr);
const pulls = JSON.parse(stdout);
```

### `loxel.version`

The SDK's version, `1`. It changes only if something that exists changes its meaning.

## Matching Loxel's look

A page starts with Loxel's background, text color and font, and follows light and dark by itself. For the rest, use these CSS variables:

| Variable                                               | For                          |
| ------------------------------------------------------ | ---------------------------- |
| `--loxel-background`, `--loxel-foreground`             | The page and its text        |
| `--loxel-muted`, `--loxel-muted-foreground`            | Hovered rows, secondary text |
| `--loxel-border`, `--loxel-ring`                       | Lines, the focus outline     |
| `--loxel-primary`, `--loxel-primary-foreground`        | The main button              |
| `--loxel-link`                                         | Links                        |
| `--loxel-success`, `--loxel-warning`, `--loxel-danger` | States                       |
| `--loxel-font`                                         | Loxel's font                 |

```css
button {
  background: var(--loxel-primary);
  color: var(--loxel-primary-foreground);
}
```

Loxel's own shortcuts keep working while a page has focus.

## What a page can and can't do

Works: JavaScript modules, CSS (also inline), and images and fonts from the plugin's folder or `data:` addresses.

Doesn't work, by design:

- Scripts written in the HTML, `onclick="..."` attributes and `eval`. Put code in `.js` files.
- Anything loaded from the internet, such as a library from a CDN. Copy it into the folder.
- `localStorage`, IndexedDB and cookies. Use `loxel.storage`.
- `alert`, pop-ups, downloads, other websites in frames, workers, WebRTC, the camera, location and the clipboard API.
- Plain links to websites. Use `loxel.openLink`.

Plugins also can't change files, start a terminal or run in the background without a panel.

## Reloading and finding mistakes

- After changing a file, click the reload button next to the plugin in Settings > Plugins. It reads the manifest again and reloads the open panels.
- If the manifest has a mistake, the panel and Settings say what to fix.
- Warnings and errors from a page's console are in Loxel's Logs panel, as `Plugin <id>: ...`.
- Disable a plugin in Settings to stop all its code. Its panels keep their place.
- Removing a plugin deletes what it stored in Loxel, not its folder.

## Limits

| What                   | Limit                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------- |
| `loxel.storage`        | 1 MB per plugin                                                                       |
| `openPanel`'s `input`  | 4096 characters as JSON                                                               |
| `loxel.files.read`     | 2 MB per file                                                                         |
| `loxel.request`        | 30 seconds, 1 MB sent, 5 MB received, 5 redirects                                     |
| `loxel.run`            | 30 seconds and 5 MB of output. Past either, the program and what it started are ended |
| Calls at the same time | 16 per page                                                                           |
| A file in the folder   | 10 MB, and 64 KB for the manifest                                                     |
| Logged messages        | 50 per page until it reloads                                                          |
