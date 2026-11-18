import type { ReactNode } from "react";

import { DraggablePanelHeader } from "@/components/panels/DraggablePanelHeader";
import {
  PANEL_HEADER_ROW,
  PanelHeaderClose,
  PanelHeaderTitle,
} from "@/components/panels/PanelHeader";
import { toggleSidebarPanel } from "@/lib/focus-navigation";
import { panelHeaderProps } from "@/lib/focus-targets";
import { cn } from "@/lib/utils";
import { type PanelId, getSidebarPanelDef } from "@/store/panel-config";
import { getActiveSidebarPanel, getToolbarItemZone } from "@/store/tools-bar";

/**
 * A side panel's header (PanelHeader.tsx's shared row): its icon and title from its definition, a
 * count of what it lists, its own controls (`children`), then Close. It is the handle that drags the
 * panel to another zone.
 */
export function ToolPanelHeader({
  panelId,
  count,
  children,
}: {
  panelId: PanelId;
  count?: number;
  children?: ReactNode;
}) {
  const { icon, label } = getSidebarPanelDef(panelId);
  return (
    <DraggablePanelHeader
      panelId={panelId}
      className={cn(PANEL_HEADER_ROW, "h-9")}
      {...panelHeaderProps()}
    >
      <PanelHeaderTitle Icon={icon} title={label} count={count} />
      {children}
      <PanelHeaderClose
        onClose={() => {
          // Not again while it slides shut, which would open it back
          const zone = getToolbarItemZone(panelId);
          if (zone && getActiveSidebarPanel(zone) === panelId) {
            toggleSidebarPanel(panelId, { fromPointer: true });
          }
        }}
      />
    </DraggablePanelHeader>
  );
}
