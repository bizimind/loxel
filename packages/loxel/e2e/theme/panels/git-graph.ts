import type { PanelShot } from "../lib";
import { clickPanelToggle } from "../lib";
import { resizeZone } from "./_dock";

/** Git panel: branches list, commit graph with a merge and labels, a selected commit's files. */
const shot: PanelShot = {
  description:
    "Git panel (bottom, enlarged): branches list, commit graph with the merged feature/search branch, HEAD/main/feature/search branch and v1.4.0 tag labels, an uncommitted-changes row, and the selected feat(search) commit; its changed files are listed in the Changes panel (left) and one file's diff is open in the center",
  run: async (ctx) => {
    const { page } = ctx;
    await page.locator('[title="Git"]').first().click();
    const merge = page.getByText("Merge branch 'feature/search'").first();
    await merge.waitFor({ state: "visible" });
    // The bottom zone opens short: room for the graph
    await resizeZone(page, "bottom", 520);
    await page.locator('[title="Hide branches"]').first().waitFor({ state: "visible" });
    await page.getByText("feat(search): substring product search").first().click();
    await ctx.settle();
    // Show the selected commit's files and open one of them.
    await clickPanelToggle(page, "Changes");
    const file = page.locator('[data-tree-path="src/search.ts"]').first();
    await file.waitFor({ state: "visible" });
    await resizeZone(page, "left", 340);
    await file.dblclick();
    await page.locator(".monaco-editor .view-lines").first().waitFor({ state: "visible" });
    await page.mouse.move(1000, 700);
    await ctx.settle();
  },
};
export default shot;
