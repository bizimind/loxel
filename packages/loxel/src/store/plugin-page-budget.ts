/**
 * What hidden plugin pages may cost. Each page is a process of its own, so they add up with every
 * worktree visited. Over the budget, the page hidden longest is unloaded, and loads again when its
 * panel is shown.
 */
import { type PluginPageEntry, unloadPluginPage, usePluginPages } from "./plugin-pages";

/** The memory hidden plugin pages may use together: about four pages. */
export const HIDDEN_PAGES_BUDGET_KB = 400 * 1024;

/** How often hidden pages are measured. */
export const REVIEW_INTERVAL_MS = 15_000;

/** What a page counts as before it can be measured. */
const TYPICAL_PAGE_KB = 90 * 1024;

/** The hidden pages to unload, given each page's memory in KB by its webContents id. */
export function pagesToUnload(
  pages: readonly PluginPageEntry[],
  memoryKB: ReadonlyMap<number, number>,
  budgetKB = HIDDEN_PAGES_BUDGET_KB,
): string[] {
  const costOf = ({ webContentsId }: PluginPageEntry) =>
    (webContentsId === null ? undefined : memoryKB.get(webContentsId)) ?? TYPICAL_PAGE_KB;
  // Most recently hidden first: those are kept while they fit.
  const hidden = pages
    .filter((page) => page.loaded && page.hiddenSince !== null)
    .toSorted((a, b) => b.hiddenSince! - a.hiddenSince!);
  let total = 0;
  return hidden.flatMap((page) => {
    total += costOf(page);
    return total > budgetKB ? [page.key] : [];
  });
}

/** Measure the hidden pages and unload those over the budget. */
export async function reviewHiddenPluginPages(): Promise<void> {
  const ids = Object.values(usePluginPages.getState().pages).flatMap(
    ({ hiddenSince, webContentsId }) =>
      hiddenSince === null || webContentsId === null ? [] : [webContentsId],
  );
  if (ids.length === 0) return;
  const usage = await window.electronAPI?.getBrowserPageUsage(ids);
  const memoryKB = new Map(usage?.pages.map((page) => [page.webContentsId, page.memoryKB]));
  // Read again: a page can have been shown meanwhile.
  const pages = Object.values(usePluginPages.getState().pages);
  for (const key of pagesToUnload(pages, memoryKB)) unloadPluginPage(key);
}
