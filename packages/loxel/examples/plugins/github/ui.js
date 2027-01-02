// @ts-check
/** Small helpers both pages share. Text from GitHub is only ever set as text, never as HTML. */

/**
 * Make an element: `el("button", { class: "row", onclick: open }, "Text", child)`.
 * @param {string} tag
 * @param {Record<string, unknown>} [props]
 * @param {...(Node | string | null | false)} children
 */
export function el(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (name.startsWith("on")) element.addEventListener(name.slice(2), /** @type {any} */ (value));
    else element.setAttribute(name, String(value));
  }
  element.append(...children.filter((child) => child !== null && child !== false));
  return element;
}

/** @param {...Node} nodes */
export function show(...nodes) {
  document.getElementById("content")?.replaceChildren(...nodes);
}

/** @param {string} text */
export const message = (text) => el("p", { class: "message" }, text);

/** @param {unknown} error */
export const failure = (error) => message(error instanceof Error ? error.message : String(error));

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "3 hours ago". @param {string} date */
export function ago(date) {
  const minutes = (Date.parse(date) - Date.now()) / 60_000;
  if (Math.abs(minutes) < 60) return relative.format(Math.round(minutes), "minute");
  if (Math.abs(minutes) < 60 * 24) return relative.format(Math.round(minutes / 60), "hour");
  return relative.format(Math.round(minutes / 60 / 24), "day");
}

/**
 * @typedef {"passed" | "failed" | "running" | "skipped"} CheckState
 * @typedef {{ name: string, state: CheckState, url: string }} Check
 */

/**
 * GitHub reports checks in two shapes: runs (Actions and apps), and older commit statuses.
 * @param {any[] | null} rollup
 * @returns {Check[]}
 */
export function checksOf(rollup) {
  return (rollup ?? []).map((check) => ({
    name: check.name ?? check.context,
    state: checkState(check.conclusion || check.state || check.status),
    url: check.detailsUrl ?? check.targetUrl ?? "",
  }));
}

/** @param {string} result @returns {CheckState} */
function checkState(result) {
  if (result === "SUCCESS") return "passed";
  if (["SKIPPED", "NEUTRAL"].includes(result)) return "skipped";
  if (["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(result)) {
    return "failed";
  }
  return "running";
}

/** One state for all of a pull request's checks, or null when it has none. @param {Check[]} checks */
export function overallState(checks) {
  for (const state of /** @type {const} */ (["failed", "running", "passed"])) {
    if (checks.some((check) => check.state === state)) return state;
  }
  return null;
}

const MARKS = { passed: "✓", failed: "✕", running: "●", skipped: "–" };

/** @param {CheckState} state */
export const checkMark = (state) =>
  el("span", { class: `check ${state}`, title: `Checks ${state}` }, MARKS[state]);

/** @type {Record<"APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED", [text: string, className: string]>} */
const REVIEWS = {
  APPROVED: ["Approved", "passed"],
  CHANGES_REQUESTED: ["Changes requested", "failed"],
  REVIEW_REQUIRED: ["Review needed", "running"],
};

/** @param {keyof typeof REVIEWS | ""} decision */
export function reviewText(decision) {
  const review = decision && REVIEWS[decision];
  return review ? el("span", { class: review[1] }, review[0]) : null;
}
