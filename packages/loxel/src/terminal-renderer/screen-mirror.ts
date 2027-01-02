/**
 * What the focused terminal's screen says, as elements in the page: a screen reader cannot read a
 * canvas. The worker sends the rows that changed, and the page keeps one element for each row, with
 * its text as its label. Text in the element would read the same, but each change of it would lay out
 * the whole page, which takes a frame with many panels open: their places depend on each other.
 */
import type { FromRenderer } from "./renderer-messages";

/** The rows of `now` that are not what was `reported` last, with their place. */
export const changedRows = (reported: readonly string[], now: readonly string[]) =>
  now.flatMap((text, row): [number, string][] => (text === reported[row] ? [] : [[row, text]]));

/** Bring the elements in `mirror` in line with a message. */
export function updateMirror(
  mirror: HTMLElement,
  { rows, changed }: Extract<FromRenderer, { type: "text" }>,
): void {
  while (mirror.childElementCount > rows) mirror.lastElementChild?.remove();
  while (mirror.childElementCount < rows) {
    const row = document.createElement("div");
    row.setAttribute("role", "listitem");
    mirror.append(row);
  }
  for (const [index, text] of changed) {
    const row = mirror.children[index];
    if (row) row.ariaLabel = text;
  }
}
