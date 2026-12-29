/**
 * Center panels' content, rendered apart from dockview: each panel renders only an empty slot in
 * its group, named as an anchor, and its content goes (through a portal, so it keeps its React
 * context) into a host in a layer over the editor area, positioned with `anchor()` to that slot and
 * clipped to the card's shape (dockview-theme.css). When dockview moves a panel, the slot moves and
 * the host follows; a move animates the hosts from where they were (panel-move-animation.ts).
 * Browser pages are hosted the same way by BrowserPagePool.tsx.
 */
import type { DockviewPanelApi } from "dockview-react";
import { type ReactNode, createContext, use, useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { isActivatedPanel } from "@/hooks/usePanelFocusHandler";
import { focusAreaProps, PANEL_OWNER_ATTR } from "@/lib/focus-targets";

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
  const anchor = `--panel-slot-${api.id.replaceAll(/[^\w-]/g, "_")}`;
  // Focus in the content is the panel's, as a click in a group activates it
  const activate = useCallback(() => {
    if (!isActivatedPanel(api)) api.setActive();
  }, [api]);

  return (
    <>
      <div className="h-full w-full" style={{ anchorName: anchor } as React.CSSProperties} />
      {layer &&
        createPortal(
          <div
            className="panel-content-host"
            style={{ positionAnchor: anchor } as React.CSSProperties}
            // Not `hidden`, so a move can keep it shown until it lands (dockview-theme.css)
            data-hidden={visible ? undefined : ""}
            onFocusCapture={activate}
            {...focusAreaProps("center")}
            {...{ [PANEL_OWNER_ATTR]: api.id }}
          >
            {children}
          </div>,
          layer,
        )}
    </>
  );
}
