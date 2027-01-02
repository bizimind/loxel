import { type LucideIcon, PictureInPicture2Icon } from "lucide-react";
import type { ReactNode } from "react";

import {
  PANEL_HEADER_ROW,
  PanelHeaderButton,
  PanelHeaderClose,
  PanelHeaderTitle,
} from "@/components/panels/PanelHeader";
import { hideAppPanel, switchAppPanelMode } from "@/lib/app-panels";
import { focusActiveCenterPanel } from "@/lib/focus-navigation";
import { panelHeaderProps } from "@/lib/focus-targets";
import { cn } from "@/lib/utils";
import { isPluginPanelKey } from "@/plugins/plugin-state";
import { type AppPanelId, useAppPanelsStore } from "@/store/app-panels";
import type { OwnAppItemId } from "@/store/panel-config";

/** What an app panel opens as outside its panel mode, for its header's toggle. */
const POPOVER_NAMES: Record<OwnAppItemId, string> = {
  notifications: "popover",
  settings: "dialog",
  resourceMonitor: "dialog",
};

/**
 * An app panel's header in the column (PanelHeader.tsx's shared row): its icon and title, what else
 * it offers (`children`: header buttons), then the switch back to its popover or dialog and Close.
 * As tall as the title row, and the window's drag handle like an empty tab row (app-panels.css).
 */
export function AppPanelHeader({
  id,
  title,
  Icon,
  children,
}: {
  id: AppPanelId;
  title: string;
  Icon: LucideIcon;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn("app-panel-header", PANEL_HEADER_ROW)}
      style={{ height: "var(--title-row-h, 36px)" }}
      data-window-drag
      {...panelHeaderProps()}
    >
      <PanelHeaderTitle Icon={Icon} title={title} />
      {children}
      {/* A plugin's panel opens only here. */}
      {!isPluginPanelKey(id) && (
        <PanelHeaderButton
          label={`Open as a ${POPOVER_NAMES[id]}`}
          Icon={PictureInPicture2Icon}
          onClick={() => switchAppPanelMode(id, "popover")}
        />
      )}
      <PanelHeaderClose
        onClose={() => {
          if (useAppPanelsStore.getState().open === id) hideAppPanel(focusActiveCenterPanel);
        }}
      />
    </div>
  );
}
