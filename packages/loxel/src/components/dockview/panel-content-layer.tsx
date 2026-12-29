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
 */
import type { DockviewPanelApi } from "dockview-react";
import {
  type ReactNode,
  createContext,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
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

/** Props of a host of a panel's content: its shape, and that focus in it is the panel's. */
export function contentHostProps(panelId: string) {
  return {
    className: "panel-content-host",
    ...focusAreaProps("center"),
    // Laid over its panel's slot, so focus in it is the panel's though outside its content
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

/** The anchor of the card of the group showing the panel, following it from group to group. */
function useCardAnchor(api: DockviewPanelApi): string | null {
  const [anchor, setAnchor] = useState<string | null>(null);
  useLayoutEffect(() => {
    const update = () => setAnchor(anchorCard(api.group));
    update();
    const subscription = api.onDidGroupChange(update);
    return () => subscription.dispose();
  }, [api]);
  return anchor;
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
  const anchor = useCardAnchor(api);
  const activate = useCallback(() => activatePanel(api), [api]);

  if (!layer) return null;
  return createPortal(
    <div
      {...contentHostProps(api.id)}
      style={{ positionAnchor: anchor ?? undefined } as React.CSSProperties}
      // Not `hidden`, so a move can keep it shown until it lands (dockview-theme.css)
      {...{ [HOST_HIDDEN_ATTR]: visible ? undefined : "" }}
      onFocusCapture={activate}
    >
      {children}
    </div>,
    layer,
  );
}
