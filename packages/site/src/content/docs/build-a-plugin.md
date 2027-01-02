---
title: Build a plugin
description: "Write a Loxel plugin: your first one in three files, the manifest, permissions, where panels go, and matching Loxel's look."
section: "Plugins"
order: 2
---

A plugin is a folder with a manifest, `loxel-plugin.json`, and ordinary HTML, CSS and JavaScript. There is no build step and nothing to install. Every call a plugin can make is in the [SDK reference](/docs/plugin-sdk), and there are complete [samples](/docs/plugin-samples) to start from.

---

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

[Add the folder](/docs/plugins#adding-a-plugin) in **Settings > Plugins**, then run **My Plugin: My Panel** from the command palette (`Cmd+Shift+P`).

For completion and type checks in your editor, copy [`loxel-plugin.d.ts`](/docs/plugin-samples#types-for-your-editor) into the folder and start your script with:

```js
// @ts-check
/// <reference path="./loxel-plugin.d.ts" />
```

---

## How a plugin works

Each panel is a web page in a sandbox. By itself the page reaches nothing: not your files, not the internet, not Loxel and not other plugins. Everything else goes through one global object, `loxel`:

1. The manifest says what the plugin needs.
2. You see that list once, and allow it or not. Until then none of the plugin's code runs.
3. The page calls `loxel`, for example `loxel.git.status()`.
4. Loxel checks the call against what you allowed, does the work itself, and returns only the result.

Calls about a worktree are always about the panel's own worktree. A plugin can't name another one, and the SDK never gives it a full path on your computer.

If the manifest later asks for more, the plugin stops until you answer again. What it stops asking for is taken away, so asking for it again is a new question.

---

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

---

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

---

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

---

## What a page can and can't do

Works: JavaScript modules, CSS (also inline), and images and fonts from the plugin's folder or `data:` addresses.

Doesn't work, by design:

- Scripts written in the HTML, `onclick="..."` attributes and `eval`. Put code in `.js` files.
- Anything loaded from the internet, such as a library from a CDN. Copy it into the folder.
- `localStorage`, IndexedDB and cookies. Use `loxel.storage`.
- `alert`, pop-ups, downloads, other websites in frames, workers, WebRTC, the camera, location and the clipboard API.
- Plain links to websites. Use `loxel.openLink`.

Plugins also can't change files, start a terminal or run in the background without a panel.

---

## Reloading and finding mistakes

- After changing a file, click the reload button next to the plugin in **Settings > Plugins**. It reads the manifest again and reloads the open panels.
- If the manifest has a mistake, the panel and Settings say what to fix.
- Warnings and errors from a page's console are in the **Logs** panel, as `Plugin <id>: ...`.
- Disable a plugin in Settings to stop all its code. Its panels keep their place.
- Removing a plugin deletes what it stored in Loxel, not its folder.
