/**
 * Added 2026-12-25.
 *
 * Converts: browser panels in center layouts saved without `renderer: "always"`, which gives it to
 * them.
 *
 * Why: with dockview's default renderer a background tab's slot loses its group's size, and the page
 * shown over it with it.
 */
import { type CenterLayout, convertCenterLayouts } from "./center-layout-rows";
import type { Migration } from "./migration";

export const browserPanelRenderer: Migration = {
  name: "browser panels without the always renderer",
  database: "stores.db",
  migrate: (db) => convertCenterLayouts(db, setBrowserRenderer),
};

function setBrowserRenderer({ panels }: CenterLayout): boolean {
  const old = Object.values(panels).filter(
    (panel) => panel.contentComponent === "browser" && panel.renderer !== "always",
  );
  for (const panel of old) panel.renderer = "always";
  return old.length > 0;
}
