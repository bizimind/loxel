/**
 * The browser pages of the window, kept loaded across worktree switches.
 *
 * A `<webview>` reloads when it is re-attached to the DOM, and a worktree switch rebuilds the
 * center layout. So browser pages don't live in their dockview panels: the window-level
 * `BrowserPagePool` renders every page, and a browser panel only lends it a slot to be shown over
 * (`attachBrowserPage`). A page whose panel's layout is not shown runs in the background until its
 * panel closes or its worktree is removed. On the way it may be frozen and resumed, or unloaded and
 * loaded again the next time its panel is shown, to keep background pages within a budget
 * (`browser-page-budget.ts`).
 *
 * An incognito tab's panel keeps no URL, title or favicon in its params and title, which are saved
 * with the layout: they live here in memory only (`useIncognitoTab`), and a placeholder panel
 * without them (after a restart, or in another window's layout) is closed.
 */
import type { DockviewPanelApi } from "dockview-react";
import { create } from "zustand";

import { WINDOW_ID } from "@/lib/window-id";
import { isStorableFavicon } from "@/url-utils";

import { activeLayoutKey, type LayoutKey, layoutServer, layoutWorktree } from "./active-worktree";
import { dropBrowserControlIntent, isBrowserPageControlled } from "./browser-control";
import { hasPanelNotification, usePanelNotificationStore } from "./panel-notifications";
import { useSettingsStore } from "./settings-store";

/** Where a page is shown: its browser panel, while that panel's layout is mounted. */
export interface PageSlot {
  /** The element in the panel's content that the page is positioned over. */
  element: HTMLElement;
  /** The panel, for its title and params, and to activate it. */
  api: DockviewPanelApi;
}

export interface BrowserPage {
  /** The browser panel's dockview id. */
  id: string;
  /** The layout the panel is in: a worktree's, or Home's. */
  layoutKey: LayoutKey;
  /** The URL the page was loaded on. */
  initialUrl: string;
  /** Whether it is an incognito tab's: in the incognito session, its tab state in memory only. */
  incognito: boolean;
  /** Where the page is shown. Null while it runs in the background. */
  slot: PageSlot | null;
  /** When the page went to the background (`Date.now()`), or null while it is shown. */
  hiddenSince: number | null;
  /** Its webview's guest webContents id, once the page has loaded. */
  webContentsId: number | null;
  /** Whether its tasks and timers are stopped (see `browser-page-budget.ts`). */
  frozen: boolean;
  /**
   * How many times it was resumed from a freeze. Chromium leaves a resumed page hidden, so the pool
   * hides and shows its host again on each.
   */
  resumes: number;
}

/**
 * Background pages kept at most, whatever the budget measures: a backstop for when it can't
 * measure (outside Electron, or a failed read).
 */
const MAX_BACKGROUND_PAGES = 100;

interface BrowserPagesState {
  /** The loaded pages by panel id, in the order they were loaded (the pool's DOM order). */
  pages: Readonly<Record<string, BrowserPage>>;
}

export const useBrowserPages = create<BrowserPagesState>()(() => ({ pages: {} }));

/**
 * The URL each panel's page is on, unloaded pages included, so a page unloaded after it navigated
 * comes back on its last URL rather than the one its layout saved when it was hidden.
 */
const pageUrls = new Map<string, { layoutKey: LayoutKey; url: string }>();

function setPages(update: (pages: Record<string, BrowserPage>) => void): void {
  const pages = { ...useBrowserPages.getState().pages };
  update(pages);
  useBrowserPages.setState({ pages });
}

/**
 * Show panel `id`'s page in `slot`, loading it on `url` (the panel's `url` param) if it isn't
 * loaded.
 */
export function attachBrowserPage(
  id: string,
  {
    layoutKey,
    url,
    incognito = false,
    slot,
  }: { layoutKey: LayoutKey; url: string; incognito?: boolean; slot: PageSlot },
): void {
  const previous = useBrowserPages.getState().pages[id];
  setPages((pages) => {
    const page = pages[id] ?? {
      id,
      layoutKey,
      initialUrl: pageUrls.get(id)?.url ?? url,
      incognito,
      slot: null,
      hiddenSince: null,
      webContentsId: null,
      frozen: false,
      resumes: 0,
    };
    pages[id] = { ...page, slot, hiddenSince: null, frozen: false };
  });
  if (previous?.frozen && previous.webContentsId !== null) resume(id, previous.webContentsId);
}

/** A new browser panel's dockview id. */
export function newBrowserPanelId(): string {
  return `browser-${crypto.randomUUID()}`;
}

/**
 * Load panel `id`'s page on `url` in the background, if it isn't loaded. Browser control uses this,
 * because it can't wait for the panel to be shown (`store/browser-control.ts`).
 */
export function loadBrowserPage(
  id: string,
  { layoutKey, url, incognito = false }: { layoutKey: LayoutKey; url: string; incognito?: boolean },
): void {
  if (useBrowserPages.getState().pages[id]) return;
  if (incognito && !getIncognitoTab(id)) openIncognitoTab(id, layoutKey, url);
  setPages((pages) => {
    pages[id] = {
      id,
      layoutKey,
      initialUrl: url,
      incognito,
      slot: null,
      hiddenSince: Date.now(),
      webContentsId: null,
      frozen: false,
      resumes: 0,
    };
  });
}

/** Resume a frozen page being shown, then have the pool show it to Chromium again. */
function resume(id: string, webContentsId: number): void {
  void window.electronAPI?.setBrowserPageFrozen(webContentsId, false).then(() => {
    const page = useBrowserPages.getState().pages[id];
    if (!page || page.webContentsId !== webContentsId) return;
    setPages((pages) => {
      pages[id] = { ...page, resumes: page.resumes + 1 };
    });
  });
}

/**
 * The panels whose page is loading a new document, for their tabs' spinner. Apart from the pages
 * and from the panels' params, which are saved with the layout: it only says what a page is doing.
 */
const useLoadingPages = create<{ loading: Readonly<Record<string, true>> }>()(() => ({
  loading: {},
}));

/** Record whether panel `id`'s page is loading a new document. */
export function setBrowserPageLoading(id: string, loading: boolean): void {
  const current = useLoadingPages.getState().loading;
  if ((current[id] === true) === loading) return;
  const next = { ...current };
  if (loading) next[id] = true;
  else delete next[id];
  useLoadingPages.setState({ loading: next });
}

/** Whether panel `id`'s page is loading a new document, shown or in the background. */
export function useIsBrowserPageLoading(id: string): boolean {
  return useLoadingPages((state) => state.loading[id] === true);
}

/** Panel `id` no longer shows its page in `element`: keep the page running in the background. */
export function detachBrowserPage(id: string, element: HTMLElement): void {
  const page = useBrowserPages.getState().pages[id];
  if (page?.slot?.element !== element) return;
  setPages((pages) => {
    pages[id] = { ...page, slot: null, hiddenSince: Date.now() };
  });
  capBackgroundPages();
}

/** Panel `id`'s webview guest webContents id, or null while its page isn't loaded or ready. */
export function useBrowserPageWebContentsId(id: string): number | null {
  return useBrowserPages((state) => state.pages[id]?.webContentsId ?? null);
}

/** Record panel `id`'s webview guest, which a new guest (a crashed page reloaded) replaces. */
export function setBrowserPageWebContents(id: string, webContentsId: number): void {
  const page = useBrowserPages.getState().pages[id];
  if (!page || page.webContentsId === webContentsId) return;
  setPages((pages) => {
    pages[id] = { ...page, webContentsId, frozen: false };
  });
  reportPlace(id);
}

/** Tell main the favicon of panel `id`'s page, for the Resource Monitor. Not for incognito pages. */
export function setBrowserPageFavicon(id: string, faviconUrl: string | undefined): void {
  reportPlace(id, faviconUrl);
}

/** Tell main which tab panel `id`'s page is in. */
function reportPlace(id: string, faviconUrl?: string): void {
  const page = useBrowserPages.getState().pages[id];
  if (!page || page.webContentsId === null) return;
  window.electronAPI?.setBrowserPagePlace(page.webContentsId, {
    worktreePath: layoutWorktree(page.layoutKey)?.path ?? null,
    windowId: WINDOW_ID,
    panelId: id,
    // Main would refuse a favicon that is too long.
    ...(faviconUrl !== undefined && isStorableFavicon(faviconUrl) ? { faviconUrl } : {}),
  });
}

/**
 * Mark panel `id`'s page frozen, once main froze its guest `webContentsId`; one shown while it was
 * being frozen is resumed at once.
 */
export function markBrowserPageFrozen(id: string, webContentsId: number): void {
  const page = useBrowserPages.getState().pages[id];
  if (!page || page.frozen || page.webContentsId !== webContentsId) return;
  if (page.slot) {
    resume(id, webContentsId);
    return;
  }
  setPages((pages) => {
    pages[id] = { ...page, frozen: true };
  });
}

/** Unload background pages; their panels load them again when shown. */
export function unloadBrowserPages(ids: readonly string[]): void {
  if (ids.length === 0) return;
  setPages((pages) => {
    for (const id of ids) delete pages[id];
  });
}

/** Record the URL panel `id`'s page is on. */
export function setBrowserPageUrl(id: string, url: string): void {
  const page = useBrowserPages.getState().pages[id];
  if (page) pageUrls.set(id, { layoutKey: page.layoutKey, url });
}

/** The title an incognito tab's panel saves with the layout, in place of its page's. */
export const INCOGNITO_TAB_TITLE = "Incognito";

/**
 * What an incognito tab shows in its tab and loads, which its panel leaves out of the layout: in
 * memory only, from the moment the tab opens until it closes.
 */
export interface IncognitoTab {
  /** The layout its panel is in. */
  layoutKey: LayoutKey;
  /** The URL its page is on, or opens on. */
  url: string;
  title: string;
  faviconUrl?: string;
}

const useIncognitoTabs = create<{ tabs: Readonly<Record<string, IncognitoTab>> }>()(() => ({
  tabs: {},
}));

/** Panel `id` is a new incognito tab in `layoutKey`'s layout, to load `url`. */
export function openIncognitoTab(id: string, layoutKey: LayoutKey, url: string): void {
  const { tabs } = useIncognitoTabs.getState();
  useIncognitoTabs.setState({ tabs: { ...tabs, [id]: { layoutKey, url, title: "" } } });
}

/** Record what incognito tab `id`'s page is on now. */
export function updateIncognitoTab(
  id: string,
  update: Partial<Pick<IncognitoTab, "url" | "title" | "faviconUrl">>,
): void {
  const { tabs } = useIncognitoTabs.getState();
  const tab = tabs[id];
  if (!tab) return;
  useIncognitoTabs.setState({ tabs: { ...tabs, [id]: { ...tab, ...update } } });
}

/** Incognito tab `id`'s page, or undefined once it is gone (or it never was this window's). */
export function useIncognitoTab(id: string): IncognitoTab | undefined {
  return useIncognitoTabs((state) => state.tabs[id]);
}

/** Incognito tab `id`'s page, read outside React. */
export function getIncognitoTab(id: string): IncognitoTab | undefined {
  return useIncognitoTabs.getState().tabs[id];
}

function closeIncognitoTabs(close: (id: string, tab: IncognitoTab) => boolean): void {
  const { tabs } = useIncognitoTabs.getState();
  const left = Object.fromEntries(Object.entries(tabs).filter(([id, tab]) => !close(id, tab)));
  if (Object.keys(left).length !== Object.keys(tabs).length) {
    useIncognitoTabs.setState({ tabs: left });
  }
}

const lastIncognitoTabClosedListeners = new Set<() => void>();

/** Call `listener` each time this window's last incognito tab closes, to drop what it kept. */
export function onLastIncognitoTabClosed(listener: () => void): void {
  lastIncognitoTabClosedListeners.add(listener);
}

// Main keeps the incognito session while any window has incognito tabs, and ends it after the last.
useIncognitoTabs.subscribe(({ tabs }, previous) => {
  const has = Object.keys(tabs).length > 0;
  if (has === Object.keys(previous.tabs).length > 0) return;
  window.electronAPI?.setHasIncognitoTabs(has);
  if (!has) for (const listener of lastIncognitoTabClosedListeners) listener();
});

/** Unload panel `id`'s page for good: its panel closed. */
export function closeBrowserPage(id: string): void {
  pageUrls.delete(id);
  dropBrowserControlIntent(id);
  closeIncognitoTabs((tabId) => tabId === id);
  if (!useBrowserPages.getState().pages[id]) return;
  setPages((pages) => {
    delete pages[id];
  });
}

/** Unload the pages of the panels in `layoutKey`'s layout for good: its worktree was removed. */
export function closeLayoutBrowserPages(layoutKey: LayoutKey): void {
  for (const [id, { layoutKey: key }] of pageUrls) {
    if (key === layoutKey) pageUrls.delete(id);
  }
  closeIncognitoTabs((_id, tab) => tab.layoutKey === layoutKey);
  const { pages } = useBrowserPages.getState();
  const closed = Object.values(pages).filter((page) => page.layoutKey === layoutKey);
  for (const page of closed) dropBrowserControlIntent(page.id);
  if (closed.length === 0) return;
  setPages((next) => {
    for (const page of Object.values(next)) {
      if (page.layoutKey === layoutKey) delete next[page.id];
    }
  });
}

/** The URL panel `id`'s page is on. */
export function browserPageUrl(page: BrowserPage): string {
  return pageUrls.get(page.id)?.url ?? page.initialUrl;
}

function originOf(url: string): string | null {
  return URL.canParse(url) ? new URL(url).origin : null;
}

/**
 * Whether a background page is worth keeping ahead of others: its site may notify, or it has a
 * notification in the notification center.
 */
export function canNotify(page: BrowserPage): boolean {
  // Incognito tabs get no notifications.
  if (page.incognito) return false;
  const server = layoutServer(page.layoutKey);
  if (hasPanelNotification(usePanelNotificationStore.getState(), server, page.id)) return true;
  const origin = originOf(browserPageUrl(page));
  return (
    origin !== null && useSettingsStore.getState().browser.notificationSites[origin] === "allow"
  );
}

/**
 * The pages in the background, as candidates for freezing or unloading. Pages of the layout being
 * shown don't count: during a switch the old layout's panels unmount before the new one's mount,
 * and those are about to be shown.
 */
export function backgroundBrowserPages(): BrowserPage[] {
  const shownLayout = activeLayoutKey();
  return Object.values(useBrowserPages.getState().pages).filter(
    (page) => !page.slot && page.layoutKey !== shownLayout,
  );
}

/**
 * Unload background pages past `MAX_BACKGROUND_PAGES`: those that can't notify first, then those
 * hidden longest, and pages under browser control last of all.
 */
function capBackgroundPages(): void {
  const background = backgroundBrowserPages();
  const excess = background.length - MAX_BACKGROUND_PAGES;
  if (excess <= 0) return;
  const unloaded = background
    .map((page) => ({
      page,
      keep:
        Number(canNotify(page)) + 2 * Number(isBrowserPageControlled(page.id, page.webContentsId)),
    }))
    .toSorted((a, b) => a.keep - b.keep || (a.page.hiddenSince ?? 0) - (b.page.hiddenSince ?? 0))
    .slice(0, excess);
  unloadBrowserPages(unloaded.map(({ page }) => page.id));
}

/** Where panel `id`'s page is shown, or null while it is in the background or not loaded. */
export function getBrowserPageSlot(id: string): PageSlot | null {
  return useBrowserPages.getState().pages[id]?.slot ?? null;
}

/** How long `whenBrowserPageAttached` waits for a layout to mount. */
const ATTACH_TIMEOUT_MS = 5000;

/**
 * Call `attached` once panel `id`'s page has a slot, i.e. its panel's layout is mounted: now, or
 * once a worktree switch or going Home has mounted it (which can fetch the layout first). Called
 * with null if that takes too long, e.g. the panel is gone.
 */
export function whenBrowserPageAttached(
  id: string,
  attached: (slot: PageSlot | null) => void,
): void {
  const current = getBrowserPageSlot(id);
  if (current) return attached(current);
  const unsubscribe = useBrowserPages.subscribe((state) => {
    const slot = state.pages[id]?.slot;
    if (!slot) return;
    clearTimeout(timer);
    unsubscribe();
    attached(slot);
  });
  const timer = setTimeout(() => {
    unsubscribe();
    attached(null);
  }, ATTACH_TIMEOUT_MS);
}
