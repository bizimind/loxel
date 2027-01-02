/**
 * Layout helpers shared by panel scripts (not a panel itself). The tool zones open narrow (the left)
 * or short (the bottom) in the 1600 px window, which truncates file names and graphs, so shots
 * resize them first.
 */
import type { Page } from "@playwright/test";

/**
 * Drag the edge between the `zone` tool zone and the editor area: the left zone's to x `to`, the
 * bottom zone's to y `to`.
 */
export async function resizeZone(page: Page, zone: "left" | "bottom", to: number): Promise<void> {
  const handle = page.getByRole("separator", { name: `Resize the ${zone} panels` });
  const box = await handle.boundingBox();
  if (!box) throw new Error(`the ${zone} zone's resize handle is not shown`);
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(zone === "left" ? to : x, zone === "left" ? y : to, { steps: 5 });
  await page.mouse.up();
}
