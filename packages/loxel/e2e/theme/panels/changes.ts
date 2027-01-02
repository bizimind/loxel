import type { PanelShot } from "../lib";
import { clickPanelToggle } from "../lib";
import { resizeZone } from "./_dock";

/** Changes panel listing the fixture's uncommitted changes, with the modified file's diff open. */
const shot: PanelShot = {
  description:
    "Changes panel (left) listing uncommitted changes (modified src/server.ts, untracked src/cart.ts, deleted scripts/report.py) with +/- counts, src/server.ts selected and its diff open in the center diff viewer",
  run: async (ctx) => {
    const { page } = ctx;
    await clickPanelToggle(page, "Changes");
    const row = page.locator('[data-tree-path="src/server.ts"]').first();
    await row.waitFor({ state: "visible" });
    await page
      .locator('[data-tree-path="scripts/report.py"]')
      .first()
      .waitFor({ state: "visible" });
    await resizeZone(page, "left", 360);
    await row.dblclick();
    await page.locator(".monaco-editor .view-lines").first().waitFor({ state: "visible" });
    await page.mouse.move(800, 990);
    await ctx.settle();
  },
};
export default shot;
