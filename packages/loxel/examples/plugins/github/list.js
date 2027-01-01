// @ts-check
/// <reference path="../../../src/plugins/loxel-plugin.d.ts" />
/** The side panel: the repository's open pull requests and issues, this branch's first. */
import { openIssues, openPulls } from "./github.js";
import {
  ago,
  checkMark,
  checksOf,
  el,
  failure,
  message,
  overallState,
  reviewText,
  show,
} from "./ui.js";

const REFRESH_MS = 60_000;

/** @type {"pulls" | "issues"} */
let tab = (await loxel.storage.get("tab")) === "issues" ? "issues" : "pulls";
/** @type {Loxel.Worktree | null} */
let worktree = null;
/** Counts loads, so a slow answer never replaces a newer one. */
let latest = 0;

/** @param {{ quiet?: boolean }} [options] `quiet` keeps the list on screen meanwhile. */
async function load({ quiet = false } = {}) {
  const current = ++latest;
  for (const name of ["pulls", "issues"]) {
    document.getElementById(`tab-${name}`)?.setAttribute("aria-selected", String(name === tab));
  }
  if (!worktree) {
    show(message("Open a worktree to see its repository."));
    return;
  }
  if (!quiet) show(message("Loading…"));
  try {
    const items = await (tab === "pulls" ? openPulls() : openIssues());
    if (current === latest) render(/** @type {any[]} */ (items));
  } catch (error) {
    if (current === latest) show(failure(error));
  }
}

/** @param {any[]} items */
function render(items) {
  if (tab === "issues") {
    show(items.length ? list(items.map(issueRow)) : message("No open issues."));
    return;
  }
  const mine = items.filter((pull) => pull.headRefName === worktree?.branch);
  const others = items.filter((pull) => !mine.includes(pull));
  show(
    el("h2", {}, "This branch"),
    mine.length ? list(mine.map(pullRow)) : message("No open pull request."),
    el("h2", {}, "Open"),
    others.length ? list(others.map(pullRow)) : message("No other pull requests."),
  );
}

/** @param {Node[]} rows */
const list = (rows) => el("ul", { class: "list" }, ...rows.map((row) => el("li", {}, row)));

/** @param {any} pull */
function pullRow(pull) {
  const state = overallState(checksOf(pull.statusCheckRollup));
  return row(pull, "pull-request", [
    pull.isDraft && el("span", {}, "Draft"),
    reviewText(pull.reviewDecision),
    state && checkMark(state),
  ]);
}

/** @param {any} issue */
function issueRow(issue) {
  const labels = issue.labels.slice(0, 2);
  return row(
    issue,
    "issue",
    labels.map((/** @type {any} */ label) => el("span", { class: "label" }, label.name)),
  );
}

/**
 * @param {any} item
 * @param {"pull-request" | "issue"} kind
 * @param {(Node | null | false)[]} extras
 */
function row(item, kind, extras) {
  return el(
    "button",
    { class: "row", onclick: () => loxel.openPanel("details", { kind, number: item.number }) },
    el("span", { class: "title" }, item.title),
    el(
      "span",
      { class: "meta" },
      el("span", {}, `#${item.number}`),
      el("span", { class: "author" }, item.author.login),
      el("span", {}, ago(item.updatedAt)),
      ...extras,
    ),
  );
}

for (const name of /** @type {const} */ (["pulls", "issues"])) {
  document.getElementById(`tab-${name}`)?.addEventListener("click", () => {
    tab = name;
    void loxel.storage.set("tab", tab);
    void load();
  });
}
document.getElementById("refresh")?.addEventListener("click", () => void load());

loxel.onContext((context) => {
  const isSame = JSON.stringify(context.worktree) === JSON.stringify(worktree) && latest > 0;
  worktree = context.worktree;
  // The context also changes with the theme, which needs no new data.
  if (!isSame) void load();
});

// Only while someone can see it, and at once when it is shown again after longer than that.
let loadedAt = Date.now();
function refreshIfOld() {
  if (document.visibilityState !== "visible" || Date.now() - loadedAt < REFRESH_MS) return;
  loadedAt = Date.now();
  void load({ quiet: true });
}
setInterval(refreshIfOld, REFRESH_MS / 4);
document.addEventListener("visibilitychange", refreshIfOld);
