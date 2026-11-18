/**
 * The window has no title bar: the center's tab rows along its top edge stand in for it. Their
 * empty space (dockview's void container, which otherwise drags the whole group) drags the window,
 * while tabs and header buttons keep working; index.css turns the marked rows into drag regions.
 * A top row starting under the title row's controls (the traffic lights and the sidebar toggle)
 * starts its tabs past them. Every group at the top edge is marked. While something is dragged in
 * the window (BrowserPagePool flags the root) the rows take drops again.
 */
import type { DockviewApi, DockviewGroupPanel } from "dockview-react";
import { type RefObject, useEffect } from "react";

import { useWindowControls } from "@/hooks/useWindowControls";

/** On a group's tab row while it is at the window's top edge. */
const WINDOW_DRAG_ATTR = "data-window-drag";
/** On a group's element while it is at the window's top edge. */
const WINDOW_TOP_ATTR = "data-window-top";
/** On a top row starting under the title row's controls, with the width to keep clear of them. */
const CONTROLS_PAD_ATTR = "data-window-controls-pad";
const CONTROLS_PAD_VAR = "--window-controls-pad";

/**
 * Keeps a dockview's groups at the window's top edge, and their tab rows as the window's title bar,
 * marked as the layout and window change.
 */
export function useWindowDragHeaders(
  api: DockviewApi | null,
  containerRef: RefObject<HTMLElement | null>,
): void {
  const insetPx = useWindowControls().inset;

  useEffect(() => {
    const container = containerRef.current;
    if (!api || !container) return;
    const update = () => {
      for (const group of api.groups) markHeader(group, insetPx);
    };
    update();
    const layoutChange = api.onDidLayoutChange(update);
    // The groups move when the columns beside the center resize it (the sidebar's width, a zone).
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => {
      layoutChange.dispose();
      observer.disconnect();
    };
  }, [api, containerRef, insetPx]);
}

function markHeader(group: DockviewGroupPanel, insetPx: number): void {
  const rect = group.element.getBoundingClientRect();
  // Floating groups move over the layout; a maximized layout's hidden groups have no height.
  const atTop = group.api.location.type === "grid" && rect.height > 0 && rect.top < 1;
  group.element.toggleAttribute(WINDOW_TOP_ATTR, atTop);
  // The group's own tab row comes before its content, so it is the first one inside it.
  const header = group.element.querySelector<HTMLElement>(".dv-tabs-and-actions-container");
  if (!header) return;
  header.toggleAttribute(WINDOW_DRAG_ATTR, atTop);
  const padding = atTop ? Math.max(0, insetPx - rect.left) : 0;
  header.toggleAttribute(CONTROLS_PAD_ATTR, padding > 0);
  if (padding > 0) header.style.setProperty(CONTROLS_PAD_VAR, `${padding}px`);
  else header.style.removeProperty(CONTROLS_PAD_VAR);
}
