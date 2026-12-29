/**
 * Renders the window's browser pages outside the dockview layouts, so they keep running when their
 * layout is swapped out (see `store/browser-pages.ts`). Each page sits in a fixed-position host laid
 * over the slot its browser panel renders, and is hidden while its slot is not shown: its tab is in
 * the background, or its layout (another worktree, or Home) is not mounted.
 */
import type { DockviewPanelApi } from "dockview-react";
import { GlobeIcon } from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

import { PanelErrorBoundary } from "@/components/dockview/panel-error-boundary";
import { isActivatedPanel } from "@/hooks/usePanelFocusHandler";
import { focusAreaProps, PANEL_OWNER_ATTR } from "@/lib/focus-targets";
import { frontendLog } from "@/lib/frontend-logger";
import { onWebviewFocus } from "@/lib/webview-focus";
import { activeLayoutKey, layoutServer, layoutWorktree } from "@/store/active-worktree";
import { useBrowserControl } from "@/store/browser-control";
import { REVIEW_INTERVAL_MS, reviewBackgroundPages } from "@/store/browser-page-budget";
import {
  type BrowserPage,
  type PageSlot,
  attachBrowserPage,
  detachBrowserPage,
  getIncognitoTab,
  useBrowserPages,
} from "@/store/browser-pages";

import { CONTROL_FRAME_CLASS } from "./BrowserControlIndicator";
import { BrowserPanel } from "./BrowserPanel";

const log = frontendLog.child("ui");

/** Mounted once per window, above the layouts, so its pages outlive them. */
export function BrowserPagePool() {
  const pages = useBrowserPages((s) => s.pages);

  // While something is dragged in the window (a tab, a file from the tree), flag the root: the pages
  // let it pass through to their slots, where dockview's drop targets see it, as over its own panel
  // content, and the title row's drag regions take drops again (index.css).
  useEffect(() => {
    const root = document.documentElement;
    const start = () => root.toggleAttribute(DRAG_ATTR, true);
    const end = () => root.toggleAttribute(DRAG_ATTR, false);
    window.addEventListener("dragstart", start, true);
    window.addEventListener("dragend", end, true);
    window.addEventListener("drop", end, true);
    return () => {
      window.removeEventListener("dragstart", start, true);
      window.removeEventListener("dragend", end, true);
      window.removeEventListener("drop", end, true);
      end();
    };
  }, []);

  // Keep background pages within the Background Tabs budget.
  useEffect(() => {
    const timer = setInterval(() => {
      reviewBackgroundPages().catch((error: unknown) => {
        log.warn("Could not review background browser pages", { error: String(error) });
      });
    }, REVIEW_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);

  return Object.values(pages).map((page) => <BrowserPageHost key={page.id} page={page} />);
}

/** Set on the document element while a drag started in the window is in progress. */
const DRAG_ATTR = "data-dragging";

const BrowserPageHost = memo(function BrowserPageHost({ page }: { page: BrowserPage }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const { slot } = page;
  const controlled = useBrowserControl(page.webContentsId) !== null;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // In the background the page keeps its size, so it doesn't lay out again.
    if (slot) return trackSlot(slot, host);
    setVisible(host, false);
    // A page loaded before its panel was ever shown (one browser control waits on) has no size of
    // its own yet: lay it out as if it filled the window, as a page opened in a tab would roughly.
    if (!host.style.width) {
      setStyle(host, "left", 0);
      setStyle(host, "top", 0);
      setStyle(host, "width", window.innerWidth);
      setStyle(host, "height", window.innerHeight);
    }
  }, [slot]);

  // Focus in the page activates its panel and its group, as a click in dockview's own panel content
  // does: the page is laid over the layout, so dockview never sees the click.
  // Focus in its toolbar arrives as a focus event; focus moving into its <webview> doesn't.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || !slot) return;
    const activate = () => {
      if (!isActivatedPanel(slot.api)) slot.api.setActive();
    };
    const offWebviewFocus = onWebviewFocus(() => {
      if (host.contains(document.activeElement)) activate();
    });
    host.addEventListener("focus", activate, { capture: true });
    return () => {
      offWebviewFocus();
      host.removeEventListener("focus", activate, { capture: true });
    };
  }, [slot]);

  return (
    <div
      ref={hostRef}
      // Over its slot, the whole of a group's card, so it takes the card's rounded corners.
      className="corner-superellipse fixed overflow-hidden rounded-(--card-radius) [[data-dragging]_&]:pointer-events-none"
      {...focusAreaProps("center")}
      // Laid over its panel's slot, so focus in it is the panel's though outside its content
      {...{ [PANEL_OWNER_ATTR]: page.id }}
    >
      <PanelErrorBoundary panelName="browser" Icon={GlobeIcon} center>
        <BrowserPanel
          url={page.initialUrl}
          incognito={page.incognito}
          panelId={page.id}
          panelApi={slot?.api ?? null}
          resumes={page.resumes}
          worktreePath={layoutWorktree(page.layoutKey)?.path ?? null}
          server={layoutServer(page.layoutKey)}
        />
      </PanelErrorBoundary>
      {/* Browser control's frame, drawn by Loxel around the page, where the page can't reach. */}
      {controlled && <div aria-hidden className={CONTROL_FRAME_CLASS} />}
    </div>
  );
});

/**
 * A browser panel's content in dockview: the slot its page is shown over. The page loads on `url`
 * the first time the panel is shown, unless browser control loaded it earlier (`loadBrowserPage`);
 * an incognito tab's on the URL kept in memory for it, and one with none kept (a placeholder from
 * before a restart, or another window's) is closed: incognito tabs don't come back, as in Chrome.
 */
export function BrowserPageSlot({
  url,
  incognito,
  panelApi,
}: {
  url: string;
  incognito: boolean;
  panelApi: DockviewPanelApi;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  // The layout the panel is in, the one shown when it mounts.
  const [layoutKey] = useState(activeLayoutKey);

  // Layouts saved before browser panels used the "always" renderer restore with the default
  // renderer; upgrade them so a background tab's slot keeps its group's size, and its page with it.
  useEffect(() => {
    if (panelApi.renderer !== "always") panelApi.setRenderer("always");
  }, [panelApi]);

  // Only the first URL: the page navigates on its own after that.
  const urlRef = useRef(url);
  useLayoutEffect(() => {
    const element = slotRef.current;
    if (!element) return;
    const pageUrl = incognito ? getIncognitoTab(panelApi.id)?.url : urlRef.current;
    if (pageUrl === undefined) {
      // After this commit: dockview is still mounting the layout.
      queueMicrotask(() => panelApi.close());
      return;
    }
    attachBrowserPage(panelApi.id, {
      layoutKey,
      url: pageUrl,
      incognito,
      slot: { element, api: panelApi },
    });
    return () => detachBrowserPage(panelApi.id, element);
  }, [panelApi, layoutKey, incognito]);

  return <div ref={slotRef} className="min-h-0 flex-1" />;
}

// ---------------------------------------------------------------------------
// Positioning
// ---------------------------------------------------------------------------

/** Placement functions of the shown pages. */
const placements = new Set<() => void>();
let mutationObserver: MutationObserver | null = null;

/**
 * Place every shown page. Runs from observer callbacks, which come before the next paint, so a page
 * moves in the same frame as its slot (dockview moves panel content in its own animation frame).
 */
function placeAll(): void {
  for (const place of placements) place();
}

/**
 * Re-place pages whenever anything in the window may have moved a slot without resizing it: an
 * inline style, class or `hidden` change (dockview positions, splits and hides panel content that
 * way; the sidebars resize that way) or a window resize. Only while a page is shown.
 */
function watchLayout(): () => void {
  if (!mutationObserver) {
    mutationObserver = new MutationObserver(placeAll);
    mutationObserver.observe(document.body, {
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden"],
    });
    window.addEventListener("resize", placeAll);
  }
  return () => {
    if (placements.size > 0 || !mutationObserver) return;
    mutationObserver.disconnect();
    mutationObserver = null;
    window.removeEventListener("resize", placeAll);
  };
}

/** Set a style property only when it changes, so placing a page doesn't trigger another placement. */
function setStyle(host: HTMLElement, property: "left" | "top" | "width" | "height", px: number) {
  const value = `${px}px`;
  if (host.style[property] !== value) host.style[property] = value;
}

/**
 * Show or hide a page's host. `visibility: hidden` also hides the page to Chromium, as a
 * background tab: it reports `document.visibilityState` "hidden" and gets background throttling,
 * and it keeps its size. Hiding it with opacity would leave it "visible".
 */
function setVisible(host: HTMLElement, visible: boolean): void {
  const value = visible ? "" : "hidden";
  if (host.style.visibility === value) return;
  // A hidden page must not keep keyboard focus, or typing would go on reaching it.
  if (
    !visible &&
    document.activeElement instanceof HTMLElement &&
    host.contains(document.activeElement)
  ) {
    document.activeElement.blur();
  }
  host.style.visibility = value;
}

/**
 * The stacking level of the layer `slot` is in (its nearest positioned ancestor with a z-index),
 * so a page in a floating group stays above the docked ones as its slot does.
 */
function stackingLevel(slot: HTMLElement): string {
  for (let el = slot.parentElement; el; el = el.parentElement) {
    const { zIndex, position } = getComputedStyle(el);
    if (zIndex !== "auto" && position !== "static") return zIndex;
  }
  return "auto";
}

/**
 * Anchor `host` to the card of the group showing its panel (the slot fills it): the page then
 * follows the card itself, frame by frame, as the editor area's layout animates (a panel moving to
 * another group), where placing it from script would only catch where the card ends up. Returns
 * whether it is anchored; a panel in no group yet isn't.
 */
function anchorToCard(slot: PageSlot, host: HTMLElement): boolean {
  const group = slot.api.group;
  const card = group?.element.querySelector<HTMLElement>(":scope > .dv-content-container");
  if (!group || !card) return false;
  const name = `--page-card-${group.id.replaceAll(/[^\w-]/g, "_")}`;
  if (card.style.getPropertyValue("anchor-name") !== name)
    card.style.setProperty("anchor-name", name);
  if (host.style.getPropertyValue("position-anchor") !== name) {
    host.style.setProperty("position-anchor", name);
    host.style.left = "anchor(left)";
    host.style.top = "anchor(top)";
    host.style.width = "anchor-size(width)";
    host.style.height = "anchor-size(height)";
  }
  return true;
}

/** Keep `host` laid over `slot`, and shown only while `slot` is. Returns a stop function. */
function trackSlot(slot: PageSlot, host: HTMLElement): () => void {
  const place = () => {
    const rect = slot.element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      if (!anchorToCard(slot, host)) {
        host.style.removeProperty("position-anchor");
        setStyle(host, "left", rect.left);
        setStyle(host, "top", rect.top);
        setStyle(host, "width", rect.width);
        setStyle(host, "height", rect.height);
      }
      const zIndex = stackingLevel(slot.element);
      if (host.style.zIndex !== zIndex) host.style.zIndex = zIndex;
    }
    setVisible(
      host,
      rect.width > 0 &&
        rect.height > 0 &&
        slot.element.checkVisibility({ visibilityProperty: true }),
    );
  };
  placements.add(place);
  const unwatch = watchLayout();
  const resizeObserver = new ResizeObserver(place);
  resizeObserver.observe(slot.element);
  place();
  return () => {
    resizeObserver.disconnect();
    placements.delete(place);
    // Off its card, the page keeps the box it had, so it doesn't lay out again in the background
    if (host.style.getPropertyValue("position-anchor")) {
      const rect = host.getBoundingClientRect();
      host.style.removeProperty("position-anchor");
      host.style.left = `${rect.left}px`;
      host.style.top = `${rect.top}px`;
      host.style.width = `${rect.width}px`;
      host.style.height = `${rect.height}px`;
    }
    unwatch();
  };
}
