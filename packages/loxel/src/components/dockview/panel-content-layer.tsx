/**
 * Center panels' content, rendered apart from dockview: each panel's content is in a host laid over
 * the card of the group showing it, with `anchor()`, and clipped to the card's shape
 * (`.panel-content-host` in dockview-theme.css). Dockview lays out only the cards; a host follows
 * its card as it moves and resizes, and its panel from card to card. A move animates the hosts from
 * where they were (panel-move-animation.ts).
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
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

import { isActivatedPanel } from "@/hooks/usePanelFocusHandler";
import { focusAreaProps, PANEL_OWNER_ATTR } from "@/lib/focus-targets";

/** On a layered host whose panel dockview doesn't show (a move can keep it shown meanwhile). */
export const HOST_HIDDEN_ATTR = "data-hidden";

/** A group's card: the box its shown panel's content fills. */
export function cardOf(group: HTMLElement): HTMLElement | null {
  return group.querySelector<HTMLElement>(":scope > .dv-content-container");
}

/** Name `group`'s card as an anchor, for the hosts of its panels, and return the name. */
export function anchorCard(group: DockviewPanelApi["group"]): string | null {
  const card = cardOf(group.element);
  if (!card) return null;
  const name = `--group-card-${group.id.replaceAll(/[^\w-]/g, "_")}`;
  if (card.style.getPropertyValue("anchor-name") !== name) {
    card.style.setProperty("anchor-name", name);
  }
  return name;
}

/**
 * The element a group's stacking level comes from: a floating group's overlay, which dockview
 * stacks above the grid and brings to the front when used. None for a group in the grid.
 */
function stackingLayerOf(group: HTMLElement): HTMLElement | null {
  for (let el = group.parentElement; el; el = el.parentElement) {
    const { zIndex, position } = getComputedStyle(el);
    if (zIndex !== "auto" && position !== "static") return el;
  }
  return null;
}

/**
 * Keep `host` over the card of the group showing `api`'s panel, as the panel moves from group to
 * group, and at that group's stacking level: a floating group's content above the grid's, and above
 * the floating groups behind it, as its card is. Calls `onPlace` after each placement, with whether
 * the host is anchored (a panel in no group yet isn't). Returns a stop function.
 */
export function trackHost(
  api: DockviewPanelApi,
  host: HTMLElement,
  onPlace?: (anchored: boolean) => void,
): () => void {
  let layerObserver: MutationObserver | null = null;
  const stack = (layer: HTMLElement | null) => {
    const zIndex = layer ? getComputedStyle(layer).zIndex : "";
    if (host.style.zIndex !== zIndex) host.style.zIndex = zIndex;
  };
  const place = () => {
    // `group` is unset until dockview has placed the panel
    const group = api.group as DockviewPanelApi["group"] | undefined;
    const name = group ? anchorCard(group) : null;
    if (name && host.style.getPropertyValue("position-anchor") !== name) {
      host.style.setProperty("position-anchor", name);
    }
    const layer = group ? stackingLayerOf(group.element) : null;
    layerObserver?.disconnect();
    layerObserver = null;
    if (layer) {
      // Brought to the front: dockview restacks the overlays' z-index
      layerObserver = new MutationObserver(() => stack(layer));
      layerObserver.observe(layer, { attributes: true, attributeFilter: ["style"] });
    }
    stack(layer);
    onPlace?.(name !== null);
  };
  place();
  const subscriptions = [api.onDidGroupChange(place), api.onDidLocationChange(place)];
  return () => {
    for (const subscription of subscriptions) subscription.dispose();
    layerObserver?.disconnect();
  };
}

/** Props of a host of a panel's content: its shape, and that focus in it is the panel's. */
export function contentHostProps(panelId: string) {
  return {
    className: "panel-content-host",
    ...focusAreaProps("center"),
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

/** Whether dockview shows the panel: its group's active tab, in a group on screen. */
function usePanelVisible(api: DockviewPanelApi): boolean {
  const [visible, setVisible] = useState(api.isVisible);
  useEffect(() => {
    setVisible(api.isVisible);
    const subscription = api.onDidVisibilityChange(({ isVisible }) => setVisible(isVisible));
    return () => subscription.dispose();
  }, [api]);
  return visible;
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
  const visible = usePanelVisible(api);
  const hostRef = useRef<HTMLDivElement>(null);
  const activate = useCallback(() => activatePanel(api), [api]);

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (host) return trackHost(api, host);
  }, [api, layer]);

  if (!layer) return null;
  return createPortal(
    <div
      ref={hostRef}
      {...contentHostProps(api.id)}
      // Not `hidden`, so a move can keep it shown until it lands (dockview-theme.css)
      {...{ [HOST_HIDDEN_ATTR]: visible ? undefined : "" }}
      onFocusCapture={activate}
    >
      {children}
    </div>,
    layer,
  );
}
