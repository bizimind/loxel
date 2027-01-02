import type { PanelShot } from "../lib";
import { resizeZone } from "./_dock";

/** The Project Files context menu on a file, with its "Open In" submenu open. */
const shot: PanelShot = {
  description:
    "Project Files tree (left) with a right-click context menu on src/server.ts: file label, New File/Folder, Rename, Cut/Copy/Paste with shortcut hints, separators, and the Open In submenu expanded with app icons; an editor is open in the center",
  run: async ({ page, fixture, open, settle }) => {
    await open("src/server.ts");
    await page.locator(".monaco-editor .view-lines").first().waitFor({ state: "visible" });
    await page.keyboard.press("Meta+Shift+E");
    const root = page.locator(`[data-tree-path="${fixture}"]`);
    await root.waitFor({ state: "visible" });

    await resizeZone(page, "left", 340);

    const src = page.locator(`[data-tree-path="${fixture}/src"]`);
    if ((await src.getAttribute("data-tree-expanded")) === null) await src.click();
    const row = page.locator(`[data-tree-path="${fixture}/src/server.ts"]`);
    await row.waitFor({ state: "visible" });
    await row.click({ button: "right" });
    const openIn = page.getByRole("menuitem", { name: "Open In" });
    await openIn.waitFor({ state: "visible" });
    await openIn.hover();
    const submenu = page.getByRole("menu").nth(1);
    await submenu.waitFor({ state: "visible" });
    await submenu.getByText("Loading apps…").waitFor({ state: "hidden" });
    await settle();
  },
};
export default shot;
