/**
 * Center panels' content, rendered apart from dockview: each panel's content is in a host laid over
 * the card of the group showing it, with `anchor()`, and clipped to the card's shape
 * (`.panel-content-host` in dockview-theme.css). Dockview lays out only the cards; a host follows
 * its card as it moves and resizes, and its panel from card to card. A layout change animates the
 * hosts from where they were (layout-change-animation.ts).
 *
 * Two owners place hosts this way:
 * - `LayeredPanelContent`: a panel's own content, through a portal (so it keeps its React context)
 *   into the layer over the editor area. It lives as long as its panel.
 * - The browser page pool (BrowserPagePool.tsx): pages outlive their layout, so their hosts stay in
 *   the pool.
 * Both place their hosts with `trackHost`. Focus in a host is its panel's (`lib/panel-focus.ts`).
 */
import type { DockviewPanelApi } from "dockview-react";
import {
  type ReactNode,
  createContext,
  use,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { isActivatedPanel } from "@/hooks/usePanelFocusHandler";
import { focusAreaProps, PANEL_OWNER_ATTR } from "@/lib/focus-targets";

/**
 * On a layered host whose panel dockview doesn't show. Not `hidden`, so a layout change can keep it
 * shown until it settles (dockview-theme.css).
 */
export const HOST_HIDDEN_ATTR = "data-hidden";

/** A group's card: the box its shown panel's content fills. */
export function cardOf(group: HTMLElement): HTMLElement | null {
  return group.querySelector<HTMLElement>(":scope > .dv-content-container");
}

/** Whether a box is laid out: a card collapsed behind a maximized group has none. */
export function hasSize(rect: DOMRect): boolean {
  return rect.width > 0 && rect.height > 0;
}

const BOX = ["left", "top", "width", "height"] as const;

/**
 * Keep `host` over the card of the group showing `api`'s panel, as the panel moves from group to
 * group. With `keepsSize` (a browser page, which would lay out again in the background) the host
 * holds its last box while its card has none: collapsed behind a maximized group, or gone with its
 * layout, after which the host stays as it was. Returns a stop function.
 */
export function trackHost(
  api: DockviewPanelApi,
  host: HTMLElement,
  { keepsSize = false }: { keepsSize?: boolean } = {},
): () => void {
  let card: HTMLElement | null = null;
  let lastBox: DOMRect | null = null;

  const pin = () => {
    if (!card) return;
    const name = `--group-card-${api.group.id.replaceAll(/[^\w-]/g, "_")}`;
    card.style.setProperty("anchor-name", name);
    host.style.setProperty("position-anchor", name);
    for (const side of BOX) host.style[side] = "";
  };
  const hold = () => {
    host.style.removeProperty("position-anchor");
    if (!lastBox) return;
    for (const side of BOX) host.style[side] = `${lastBox[side]}px`;
  };
  const follow = () => {
    const rect = card?.isConnected ? card.getBoundingClientRect() : null;
    if (rect && hasSize(rect)) {
      lastBox = rect;
      pin();
    } else if (lastBox) hold();
  };

  // The card, not the host or the panel's slot: a held host doesn't resize, and a background tab's
  // slot is out of the layout, so neither would tell when the card comes back
  const observer = keepsSize ? new ResizeObserver(follow) : null;
  const place = () => {
    const next = cardOf(api.group.element);
    if (card && card !== next) observer?.unobserve(card);
    card = next;
    if (!observer) return pin();
    if (card) observer.observe(card);
    follow();
  };
  place();
  const groupChange = api.onDidGroupChange(place);
  return () => {
    groupChange.dispose();
    observer?.disconnect();
    if (keepsSize) hold();
  };
}

/** Props of a host of a panel's content: its shape, and that focus in it is the panel's. */
export function contentHostProps(panelId: string) {
  return {
    className: "panel-content-host",
    ...focusAreaProps("center"),
    // A press on nothing focusable in it focuses the host itself, which activates its panel
    tabIndex: -1,
    // Outside its panel's content in dockview, so focus in it is the panel's
    [PANEL_OWNER_ATTR]: panelId,
  };
}

/** Activate the panel, as a click in dockview's own panel content does: hosts are outside it. */
export function activatePanel(api: DockviewPanelApi): void {
  if (!isActivatedPanel(api)) api.setActive();
}

const LayerContext = createContext<HTMLElement | null>(null);

/** The layer the editor area's panels render their content into; wraps the editor area. */
export function PanelContentLayer({ children }: { children: ReactNode }) {
  const [layer, setLayer] = useState<HTMLElement | null>(null);
  return (
    <LayerContext value={layer}>
      {children}
      <div ref={setLayer} className="panel-content-layer" />
    </LayerContext>
  );
}

/** A center panel's content, rendered in the layer over its group's card. */
export function LayeredPanelContent({
  api,
  children,
}: {
  api: DockviewPanelApi;
  children: ReactNode;
}) {
  const layer = use(LayerContext);
  const hostRef = useRef<HTMLDivElement>(null);
  const activate = useCallback(() => activatePanel(api), [api]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    // Shown with its tab, at once: a layout change measures the hosts it shows and hides
    const show = () => host.toggleAttribute(HOST_HIDDEN_ATTR, !api.isVisible);
    show();
    const visibility = api.onDidVisibilityChange(show);
    const stopTracking = trackHost(api, host);
    return () => {
      visibility.dispose();
      stopTracking();
    };
  }, [api, layer]);

  if (!layer) return null;
  return createPortal(
    <div ref={hostRef} {...contentHostProps(api.id)} onFocusCapture={activate}>
      {children}
    </div>,
    layer,
  );
}
