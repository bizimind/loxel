/**
 * Center panels' content, rendered apart from dockview. Each panel renders only an empty slot in its
 * group, and its content goes into a host laid over the slot with `anchor()`, clipped to the card's
 * shape (`.panel-content-host` in dockview-theme.css). When dockview moves a panel, the slot moves
 * and the host follows; a move animates the hosts from where they were (panel-move-animation.ts).
 *
 * Two owners place hosts this way:
 * - `LayeredPanelContent`: a panel's own content, through a portal (so it keeps its React context)
 *   into the layer over the editor area, anchored to the panel's slot. It lives as long as its panel.
 * - The browser page pool (BrowserPagePool.tsx): pages outlive their layout, so their hosts stay in
 *   the pool and are anchored to their group's card.
 */
import type { DockviewPanelApi } from "dockview-react";
import { type ReactNode, createContext, use, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { isActivatedPanel } from "@/hooks/usePanelFocusHandler";
import { focusAreaProps, PANEL_OWNER_ATTR } from "@/lib/focus-targets";

/** On a layered host whose panel dockview doesn't show (a move can keep it shown meanwhile). */
export const HOST_HIDDEN_ATTR = "data-hidden";

function anchorIdent(id: string): string {
  return id.replaceAll(/[^\w-]/g, "_");
}

/** The anchor name of a panel's slot. */
function slotAnchor(panelId: string): string {
  return `--panel-slot-${anchorIdent(panelId)}`;
}

/** The anchor name of a group's card. */
export function cardAnchor(groupId: string): string {
  return `--group-card-${anchorIdent(groupId)}`;
}

/** A group's card: the box its shown panel's content fills. */
export function cardOf(group: HTMLElement): HTMLElement | null {
  return group.querySelector<HTMLElement>(":scope > .dv-content-container");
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

/** A center panel's content, rendered in the layer over the panel's slot. */
export function LayeredPanelContent({
  api,
  children,
}: {
  api: DockviewPanelApi;
  children: ReactNode;
}) {
  const layer = use(LayerContext);
  const visible = usePanelVisible(api);
  const anchor = slotAnchor(api.id);
  const activate = useCallback(() => activatePanel(api), [api]);

  return (
    <>
      <div className="h-full w-full" style={{ anchorName: anchor } as React.CSSProperties} />
      {layer &&
        createPortal(
          <div
            {...contentHostProps(api.id)}
            style={{ positionAnchor: anchor } as React.CSSProperties}
            // Not `hidden`, so a move can keep it shown until it lands (dockview-theme.css)
            {...{ [HOST_HIDDEN_ATTR]: visible ? undefined : "" }}
            onFocusCapture={activate}
          >
            {children}
          </div>,
          layer,
        )}
    </>
  );
}
