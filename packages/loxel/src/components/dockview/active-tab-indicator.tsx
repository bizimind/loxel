import type { IDockviewHeaderActionsProps } from "dockview-react";
import { useEffect, useRef } from "react";

/** How long after a resize of its tab row the indicator still follows its tab at once. */
const SETTLE_MS = 150;

/** Room kept between the active tab and a faded end of the strip, so the fade never covers it. */
const ACTIVE_TAB_MARGIN_PX = 28;

/** Scroll the strip just enough to show its active tab whole, clear of the fades at its ends. */
function scrollActiveTabIntoView(strip: Element): void {
  const tab = strip.querySelector<HTMLElement>(":scope > .dv-tab.dv-active-tab");
  if (!tab) return;
  const start = tab.offsetLeft - ACTIVE_TAB_MARGIN_PX;
  const end = tab.offsetLeft + tab.offsetWidth + ACTIVE_TAB_MARGIN_PX;
  if (start < strip.scrollLeft) strip.scrollLeft = start;
  else if (end > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = end - strip.clientWidth;
}

/**
 * A group's active-tab indicator: one underline per tab row, in dockview's left header actions,
 * drawn under the active tab's icon, title and close button with CSS anchor positioning
 * (dockview-theme.css). They are the anchor, so when another tab activates the underline glides and
 * resizes to it rather than appearing there. The card's top rim, drawn on the group, is anchored
 * to the active tab as well.
 *
 * Two cases need help from here:
 * - A resize (dragging a divider, the window) moves the anchors on every frame, which the
 *   underline and the rim must follow at once: while its tab row is being resized the group is
 *   marked `data-resizing`, which drops their glide. A ResizeObserver callback runs before the
 *   frame is painted, so the glide a resize frame started is gone before it shows.
 * - Scrolling the tab strip moves the tabs without the browser re-resolving every anchor (only
 *   the underline's default one follows), so on each scroll the group is marked
 *   `data-anchor-refresh` for one style pass, which takes the underline and the rim out and back.
 *
 * It also fades out the tabs at a side of the strip that has more of them scrolled out of view:
 * the row is marked `data-overflow-start` / `data-overflow-end`, kept current as the strip scrolls,
 * resizes and gains or loses tabs, and keeps the active tab scrolled into view, whole, as it
 * changes and as the strip narrows.
 */
export function ActiveTabIndicator({ api }: IDockviewHeaderActionsProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const row = ref.current?.closest(".dv-tabs-and-actions-container");
    const group = row?.parentElement;
    if (!row || !group) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      group.toggleAttribute("data-resizing", true);
      clearTimeout(timer);
      timer = setTimeout(() => group.removeAttribute("data-resizing"), SETTLE_MS);
    });
    observer.observe(row);

    const strip = row.querySelector(".dv-tabs-container");
    // After dockview marks the newly active tab
    let frame = 0;
    const showActiveTab = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => strip && scrollActiveTabIntoView(strip));
    };
    const activeChange = api.onDidActivePanelChange(showActiveTab);
    const updateOverflow = () => {
      if (!strip) return;
      row.toggleAttribute("data-overflow-start", strip.scrollLeft > 1);
      row.toggleAttribute(
        "data-overflow-end",
        strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1,
      );
    };
    updateOverflow();
    // The strip and each of its tabs: a full strip keeps its size as a tab is added, closed or
    // renamed, and a new tab's content renders after it is added.
    // Only real changes, so a scroll of the strip made by hand stays: observing an element again
    // reports its size, unchanged, at once, and the count of tabs out of view beside the strip
    // can nudge its width by a fraction of a pixel as it scrolls.
    const widths = new WeakMap<Element, number>();
    const overflowObserver = new ResizeObserver((entries) => {
      const changed = entries.filter(
        (e) => Math.abs((widths.get(e.target) ?? -1) - e.contentRect.width) >= 1,
      );
      for (const entry of changed) widths.set(entry.target, entry.contentRect.width);
      if (changed.length === 0) return;
      updateOverflow();
      showActiveTab();
    });
    const observeTabs = () => {
      if (!strip) return;
      overflowObserver.disconnect();
      overflowObserver.observe(strip);
      for (const tab of strip.children) overflowObserver.observe(tab);
    };
    observeTabs();
    const tabsObserver = new MutationObserver(() => {
      observeTabs();
      updateOverflow();
    });
    if (strip) tabsObserver.observe(strip, { childList: true });

    // Scroll events come once per frame, before it is painted.
    const onScroll = () => {
      group.toggleAttribute("data-anchor-refresh", true);
      // Reading layout applies the style without them, then they come back re-anchored, at once.
      void group.offsetWidth;
      group.removeAttribute("data-anchor-refresh");
      updateOverflow();
    };
    strip?.addEventListener("scroll", onScroll, { passive: true });

    return () => {
      observer.disconnect();
      activeChange.dispose();
      cancelAnimationFrame(frame);
      overflowObserver.disconnect();
      tabsObserver.disconnect();
      clearTimeout(timer);
      strip?.removeEventListener("scroll", onScroll);
      group.removeAttribute("data-resizing");
    };
  }, [api]);

  return (
    <>
      <div ref={ref} className="active-tab-indicator" aria-hidden />
      <div className="tab-strip-fade" data-side="start" aria-hidden />
      <div className="tab-strip-fade" data-side="end" aria-hidden />
    </>
  );
}
