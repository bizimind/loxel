// @ts-check
/// <reference path="../../../src/plugins/loxel-plugin.d.ts" />
/** The smallest useful plugin: it greets the worktree and keeps a count. It asks for no access. */

/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

// Runs now, and again whenever the worktree or the theme changes.
loxel.onContext(({ worktree }) => {
  byId("greeting").textContent = worktree ? `Hello, ${worktree.name}!` : "Hello!";
});

let count = Number(await loxel.storage.get("count"));
byId("count").textContent = String(count);

byId("click").addEventListener("click", async () => {
  count++;
  byId("count").textContent = String(count);
  await loxel.storage.set("count", count);
});
