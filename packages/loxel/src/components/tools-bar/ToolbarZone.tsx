import { createContext, useCallback, useContext } from "react";

import { type PanelId, isSidebarPanel } from "@/store/panel-config";
import type { SidebarZone } from "@/store/settings-store";
import { movePanelToZone } from "@/store/tools-bar";

const ToolbarZoneContext = createContext<SidebarZone | null>(null);

/** Read the zone from the nearest ToolbarZone ancestor. */
export function useToolbarZone(): SidebarZone {
  const zone = useContext(ToolbarZoneContext);
  if (!zone) throw new Error("useToolbarZone must be used inside a <ToolbarZone>");
  return zone;
}

/** The drag data type of a dragged tool panel; the value is its id. */
const PANEL_DRAG_TYPE = "application/x-loxel-panel";

/**
 * Starts dragging a tool panel (its toolbar icon, or its header): the zones and the toolbars take
 * it as a move to them.
 */
export function startPanelDrag(e: React.DragEvent, panelId: PanelId, image: HTMLElement | null) {
  e.dataTransfer.setData(PANEL_DRAG_TYPE, panelId);
  e.dataTransfer.effectAllowed = "move";
  if (image) e.dataTransfer.setDragImage(image, 16, 16);
}

/** Whether a drag carries a tool panel. Its id can only be read on drop. */
export function isPanelDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes(PANEL_DRAG_TYPE);
}

/** The tool panel a drop carries, or null for any other drop. */
export function droppedPanel(e: React.DragEvent): PanelId | null {
  const id = e.dataTransfer.getData(PANEL_DRAG_TYPE);
  return isSidebarPanel(id) ? id : null;
}

/**
 * Provides zone context to child ToolsBarIcon components and handles
 * drop events — when a toolbar icon is dropped here, the panel moves
 * to this zone in both the toolbar store and the dockview layout.
 */
export function ToolbarZone({
  zone,
  className,
  children,
}: {
  zone: SidebarZone;
  className?: string;
  children: React.ReactNode;
}) {
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      const panelId = droppedPanel(e);
      if (!panelId) return;
      e.preventDefault();
      movePanelToZone(panelId, zone);
    },
    [zone],
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!isPanelDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }, []);

  return (
    <ToolbarZoneContext value={zone}>
      <div className={className} onDrop={handleDrop} onDragOver={handleDragOver}>
        {children}
      </div>
    </ToolbarZoneContext>
  );
}
