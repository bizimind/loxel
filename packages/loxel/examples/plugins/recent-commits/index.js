// @ts-check
/// <reference path="../../../src/plugins/loxel-plugin.d.ts" />
/** Reads Git with `read: ["git"]`. It sits at the bottom, so it follows the worktree you open. */

/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/** @param {string} text */
function span(text) {
  const element = document.createElement("span");
  element.textContent = text;
  return element;
}

async function load() {
  try {
    const [status, commits] = await Promise.all([loxel.git.status(), loxel.git.log({ limit: 20 })]);
    const changed = new Set(
      [...status.staged, ...status.unstaged, ...status.conflicted].map((file) => file.path),
    );
    byId("summary").textContent =
      `${status.branch ?? "No branch"}: ${changed.size} changed, ${status.untracked.length} new`;
    byId("commits").replaceChildren(
      ...commits.map(({ message, author }) => {
        const row = document.createElement("li");
        row.append(span(message), span(author));
        return row;
      }),
    );
  } catch (error) {
    byId("summary").textContent = error instanceof Error ? error.message : String(error);
    byId("commits").replaceChildren();
  }
}

let shown = "";
loxel.onContext(({ worktree }) => {
  // The context also changes with the theme, which needs no new data.
  const wanted = JSON.stringify(worktree);
  if (wanted === shown) return;
  shown = wanted;
  void load();
});
