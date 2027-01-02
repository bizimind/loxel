---
title: Plugin SDK
description: Every call a Loxel plugin can make, the permission each needs, and the limits.
section: "Plugins"
order: 3
---

Everything is on the global `loxel`. Calls return promises, and reject with an `Error` whose message says what went wrong, which you can show as it is. The exact types are in [`loxel-plugin.d.ts`](/docs/plugin-samples#types-for-your-editor).

---

## `loxel.onContext(callback)`

Calls `callback` now, and again each time something changes: the worktree, its branch, the theme, or what the panel was opened with. Returns a function that stops it.

```js
loxel.onContext(({ worktree, theme, input }) => {
  worktree; // { name: "fix-login", branch: "fix/login", project: "shop" }, or null
  theme; // { type: "dark", values: { background: "#131313", ... } }
  input; // what openPanel was given, or null
});
```

It is also called for changes you may not care about. Compare before loading data again, as [Recent Commits](/docs/plugin-samples#recent-commits) does.

---

## `loxel.openPanel(panelId, input?)`

Opens another of the plugin's panels. It works only right after the user clicked or pressed a key in the page. A tab gets `input` in its context and keeps it after a restart. Each `editor` panel has one tab per worktree, so opening it again replaces `input`. Other places ignore `input`.

```js
row.addEventListener("click", () => loxel.openPanel("card", { number: 12 }));
```

---

## `loxel.storage`

The plugin's own data: any JSON values, shared by all its panels and kept until the plugin is removed. A key that was never set gives `null`.

```js
await loxel.storage.set("filter", { state: "open" });
const filter = await loxel.storage.get("filter");
await loxel.storage.remove("filter");
```

---

## `loxel.worktrees.list()`

Needs `read: ["worktrees"]`.

```js
const worktrees = await loxel.worktrees.list();
// [{ name: "fix-login", branch: "fix/login", project: "shop" }, ...]
```

---

## `loxel.git.status()` and `loxel.git.log({ limit? })`

Need `read: ["git"]`. `limit` is 50 unless you say otherwise, and 200 at most.

```js
const { branch, ahead, behind, staged, unstaged, untracked } = await loxel.git.status();
// staged and unstaged: [{ path: "src/app.ts", status: "M" }, ...], untracked: ["new.txt", ...]
const commits = await loxel.git.log({ limit: 10 });
// [{ hash, message, author, date }, ...]
```

---

## `loxel.files.read(path)` and `loxel.files.list(path?)`

Need `read: ["files"]`. Paths start at the worktree's root. Text files only. Git's own data, files outside the worktree (also through links) and the project's other worktrees are refused.

```js
const text = await loxel.files.read("package.json");
const entries = await loxel.files.list("src"); // [{ name: "app.ts", type: "file" }, ...]
```

---

## `loxel.request(url, { method?, headers?, body? })`

Needs the website in `hosts`. Use it instead of `fetch`, which reaches only the plugin's own files. It sends `GET` or `POST` over https, without cookies, and `body` is text. A redirect works only if it leads to an allowed host. A status such as 404 doesn't reject, so check it.

```js
const { status, headers, body } = await loxel.request("https://api.example.com/cards");
if (status === 200) render(JSON.parse(body));
```

---

## `loxel.openLink(url)`

Needs the website in `links`. Opens an https page in a browser tab. It works only right after the user clicked or pressed a key in the page.

```js
button.addEventListener("click", () => loxel.openLink("https://example.com/cards/12"));
```

---

## `loxel.run(program, args?)`

Needs the program in `programs`. Runs it in the panel's worktree and waits for it to end. There is no shell, so each argument arrives as it is, with no quoting, and pipes or `*` don't work. A program that fails doesn't reject, so check `exitCode`.

```js
const { exitCode, stdout, stderr } = await loxel.run("gh", ["pr", "list", "--json", "title"]);
if (exitCode !== 0) throw new Error(stderr);
const pulls = JSON.parse(stdout);
```

---

## `loxel.version`

The SDK's version, `1`. It changes only if something that exists changes its meaning.

---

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
