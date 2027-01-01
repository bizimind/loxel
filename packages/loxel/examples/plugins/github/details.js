// @ts-check
/// <reference path="../../../src/plugins/loxel-plugin.d.ts" />
/** The editor-area tab: one pull request or issue in full. */
import { issue, pull } from "./github.js";
import { ago, checkMark, checksOf, el, failure, message, reviewText, show } from "./ui.js";

/** Counts loads, so a slow answer never replaces a newer one. */
let latest = 0;

/** @param {{ kind: "pull-request" | "issue", number: number }} item */
async function load({ kind, number }) {
  const current = ++latest;
  show(message("Loading…"));
  try {
    const item = await (kind === "issue" ? issue(number) : pull(number));
    if (current === latest) render(kind, item);
  } catch (error) {
    if (current === latest) show(failure(error));
  }
}

/** @param {"pull-request" | "issue"} kind @param {any} item */
function render(kind, item) {
  show(
    el(
      "header",
      { class: "heading" },
      el("h1", {}, item.title, " ", el("span", { class: "number" }, `#${item.number}`)),
      el("button", { class: "button", onclick: () => loxel.openLink(item.url) }, "Open on GitHub"),
    ),
    el(
      "p",
      { class: "meta" },
      stateBadge(item),
      el("span", {}, `${item.author.login} opened this ${ago(item.createdAt)}`),
      kind === "pull-request" && el("code", {}, `${item.headRefName} → ${item.baseRefName}`),
      reviewText(item.reviewDecision),
      ...(item.labels ?? []).map((/** @type {any} */ label) =>
        el("span", { class: "label" }, label.name),
      ),
    ),
    text(item.body),
    ...(kind === "pull-request" ? [checks(item), files(item)] : []),
    comments(item.comments),
  );
}

/** @param {any} item */
function stateBadge({ state, isDraft }) {
  const name = isDraft && state === "OPEN" ? "draft" : state.toLowerCase();
  return el("span", { class: `state ${name}` }, name);
}

/** @param {string} body */
const text = (body) => el("div", { class: "body" }, body.trim() || "No description.");

/** @param {string} title @param {(Node | null)[]} children */
const section = (title, ...children) => el("section", {}, el("h2", {}, title), ...children);

/** @param {any} pull */
function checks({ statusCheckRollup }) {
  const all = checksOf(statusCheckRollup);
  if (all.length === 0) return section("Checks", message("No checks."));
  const passed = all.filter((check) => check.state === "passed").length;
  const rows = all.map(({ name, state, url }) =>
    el(
      "li",
      {},
      checkMark(state),
      el("span", { class: "title" }, name),
      url.startsWith("https://github.com/") &&
        el("button", { class: "link", onclick: () => loxel.openLink(url) }, "Details"),
    ),
  );
  return section(`Checks · ${passed} of ${all.length} passed`, el("ul", { class: "box" }, ...rows));
}

/** @param {any} pull */
function files({ files, additions, deletions }) {
  const rows = files.map((/** @type {any} */ file) =>
    el("li", {}, el("code", { class: "title" }, file.path), changes(file)),
  );
  return section(
    `Files · ${files.length}`,
    el("p", { class: "meta" }, changes({ additions, deletions })),
    el("ul", { class: "box" }, ...rows),
  );
}

/** @param {{ additions: number, deletions: number }} counts */
const changes = ({ additions, deletions }) =>
  el(
    "span",
    { class: "changes" },
    el("span", { class: "passed" }, `+${additions}`),
    " ",
    el("span", { class: "failed" }, `−${deletions}`),
  );

/** @param {any[]} all */
function comments(all) {
  if (all.length === 0) return section("Comments", message("No comments."));
  const items = all.map((comment) =>
    el(
      "article",
      { class: "comment" },
      el("p", { class: "meta" }, `${comment.author.login} · ${ago(comment.createdAt)}`),
      text(comment.body),
    ),
  );
  return section(`Comments · ${all.length}`, ...items);
}

let shown = "";
loxel.onContext(({ input }) => {
  // The context also changes with the theme, which needs no new data.
  const wanted = JSON.stringify(input);
  if (wanted === shown) return;
  shown = wanted;
  if (input) void load(/** @type {any} */ (input));
  else show(message("Pick a pull request or an issue in the GitHub side panel."));
});
