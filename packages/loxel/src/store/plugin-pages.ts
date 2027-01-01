/**
 * The window's plugin pages. A `<webview>` reloads when it moves in the DOM, and a worktree switch
 * rebuilds the layout, so pages live in the window-level PluginPagePool. A plugin's panel only lends
 * its page a place to be shown over (`attachPluginPage`).
 */
import { create } from "zustand";

import type { WorktreeRef } from "@/api/worktree-ref";
import type { PluginPanelKey } from "@/plugins/plugin-state";

import type { LayoutKey } from "./active-worktree";
import { findPluginPanel, usePluginsStore } from "./plugins";

export interface PluginPageSlot {
  /** The element the page is shown over. */
  element: HTMLElement;
  /** The panel's id where it is shown: its dockview id, or its key. Focus in the page is its. */
  panelId: string;
  /** Runs when the page takes focus. */
  onFocus?: () => void;
}

export interface PluginPageEntry {
  /** One page per panel and what the panel is about, such as its worktree. */
  key: string;
  panel: PluginPanelKey;
  /** The worktree the page is about, or null for the one the window shows. */
  worktree: WorktreeRef | null;
  input: unknown;
  /** Null while the page runs in the background. */
  slot: PluginPageSlot | null;
  /** Its webview's webContents id, once it has loaded. */
  webContentsId: number | null;
  /** False until it is first shown, and after the budget unloaded it (plugin-page-budget.ts). */
  loaded: boolean;
  /** When it was last hidden (`Date.now()`), or null while it is shown. */
  hiddenSince: number | null;
}

export const usePluginPages = create<{ pages: Readonly<Record<string, PluginPageEntry>> }>(() => ({
  pages: {},
}));

function update(key: string, change: Partial<PluginPageEntry>): void {
  usePluginPages.setState(({ pages }) => {
    const page = pages[key];
    return page ? { pages: { ...pages, [key]: { ...page, ...change } } } : { pages };
  });
}

/** The key of the page of a plugin's editor-area tab. */
export function pluginTabPageKey(layoutKey: LayoutKey, panelId: string): string {
  return `${layoutKey}|${panelId}`;
}

/** Show the page with this key over `slot`, loading it if it isn't loaded. */
export function attachPluginPage(
  page: Pick<PluginPageEntry, "key" | "panel" | "worktree" | "input">,
  slot: PluginPageSlot,
): void {
  usePluginPages.setState(({ pages }) => ({
    pages: {
      ...pages,
      [page.key]: {
        webContentsId: null,
        loaded: false,
        hiddenSince: null,
        ...pages[page.key],
        ...page,
        slot,
      },
    },
  }));
}

/** Leave the page running in the background, unless another slot has taken it already. */
export function detachPluginPage(key: string, element: HTMLElement): void {
  if (usePluginPages.getState().pages[key]?.slot?.element === element) update(key, { slot: null });
}

/** The page is on screen now, or no longer is. Showing it loads it. */
export function setPluginPageShown(key: string, shown: boolean): void {
  const page = usePluginPages.getState().pages[key];
  if (!page) return;
  if (shown) {
    if (!page.loaded || page.hiddenSince !== null) update(key, { loaded: true, hiddenSince: null });
  } else if (page.hiddenSince === null) update(key, { hiddenSince: Date.now() });
}

/** Unload a hidden page to free its memory. It loads again when shown. */
export function unloadPluginPage(key: string): void {
  if (usePluginPages.getState().pages[key]?.hiddenSince === null) return;
  update(key, { loaded: false, webContentsId: null });
}

/** On a page's host; the value is the page's key. */
export const PLUGIN_PAGE_ATTR = "data-plugin-page";

/** The element a plugin's page is shown over, for something in the page's host. Null otherwise. */
export function pluginPanelAround(element: Element): HTMLElement | null {
  const key = element.closest(`[${PLUGIN_PAGE_ATTR}]`)?.getAttribute(PLUGIN_PAGE_ATTR);
  return (key && usePluginPages.getState().pages[key]?.slot?.element) || null;
}

export function setPluginPageContents(key: string, webContentsId: number): void {
  update(key, { webContentsId });
}

/** Unload the pages `which` picks. */
export function closePluginPages(which: (page: PluginPageEntry) => boolean): void {
  usePluginPages.setState(({ pages }) => ({
    pages: Object.fromEntries(Object.entries(pages).filter(([, page]) => !which(page))),
  }));
}

// A plugin that stopped running takes its pages with it. Its panels show why instead.
usePluginsStore.subscribe((state) => {
  closePluginPages((page) => findPluginPanel(page.panel, state)?.plugin.status !== "running");
});
