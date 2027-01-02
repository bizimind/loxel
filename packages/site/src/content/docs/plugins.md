---
title: Plugins
description: Add your own panels to Loxel from a folder on your computer, and decide what each plugin may reach.
section: "Plugins"
order: 1
---

Plugins add panels to Loxel: a view of your pull requests, a service's status, your team's board. A plugin is a folder on your computer, and it reaches only what you allow.

Plugins are experimental. They are off until you turn them on, and how they are written can still change.

---

## Adding a plugin

1. Open **Settings > Plugins** and turn plugins on.
2. Choose **Add Plugin From Folder** and pick the plugin's folder.
3. Read what it asks for, then choose **Allow** or **Not Now**. Until you allow it, none of its code runs.
4. Open its panel from its button, or from the command palette (`Cmd+Shift+P`) by its name. Panels that open as a tab have no button, so use the command palette for those.

To try it, download one of the [samples](/docs/plugin-samples), or [build your own](/docs/build-a-plugin) in a few minutes.

You can give a plugin's panels shortcuts in **Settings > Keybindings**, like any other command.

---

## What a plugin can reach

There are two kinds of plugin, and the question Loxel asks tells you which one you have:

- **Sandboxed.** It reaches only what the question lists, such as your worktree's Git history or one website. Everything else is refused.
- **Runs programs.** It can also start the programs the question names, such as `gh`. Those run outside the sandbox, so the plugin can do anything you can do with them. Allow it only if you trust whoever wrote it.

Loxel also warns you when a plugin could both read something of yours and send it somewhere.

If a plugin later asks for more, it stops until you answer again. Every plugin can see the name, branch and project of the worktree its panel is for.

---

## Managing plugins

In **Settings > Plugins**, each plugin has:

- **What it can do**: what you allowed, and **Revoke Access** to take it back.
- A switch to disable it. None of its code runs then, and its panels keep their place.
- **Reload**, to load its files again after they changed.
- **Remove**, which deletes what it stored in Loxel, but not its folder.

Turning plugins off stops all of them.
