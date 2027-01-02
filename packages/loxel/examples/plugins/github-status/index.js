// @ts-check
/// <reference path="../../../src/plugins/loxel-plugin.d.ts" />
/** Talks to one website with `hosts`, and opens it with `links`. It sits at the window's edge. */

const SITE = "https://www.githubstatus.com";
const REFRESH_MS = 5 * 60_000;

/** @param {string} id */
const byId = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

async function load() {
  try {
    const response = await loxel.request(`${SITE}/api/v2/summary.json`);
    if (response.status !== 200) throw new Error(`The site answered ${response.status}`);
    const { status, components } = JSON.parse(response.body);
    byId("summary").textContent = status.description;
    // One entry is only a note that points to the site.
    const parts = components.filter((/** @type {any} */ part) => !part.name.startsWith("Visit"));
    byId("parts").replaceChildren(
      ...parts.map((/** @type {{ name: string, status: string }} */ part) => {
        const row = document.createElement("li");
        row.className = part.status === "operational" ? "operational" : "problem";
        row.textContent = part.name;
        return row;
      }),
    );
  } catch (error) {
    byId("summary").textContent = error instanceof Error ? error.message : String(error);
  }
}

byId("open").addEventListener("click", () => void loxel.openLink(SITE));
void load();
// Only while someone can see it.
setInterval(() => {
  if (document.visibilityState === "visible") void load();
}, REFRESH_MS);
