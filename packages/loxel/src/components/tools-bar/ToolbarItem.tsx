import { ActivityIcon, type LucideIcon, SettingsIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";

import { NotificationBell } from "@/components/notifications/NotificationBell";
import { appPanelToggleProps, openAppItem } from "@/lib/app-panels";
import { focusActiveCenterPanel } from "@/lib/focus-navigation";
import { toolbarItemProps } from "@/lib/focus-targets";
import { cn } from "@/lib/utils";
import { useAppPanelsStore } from "@/store/app-panels";
import type { ToolbarAppItemId, ToolbarItemId } from "@/store/panel-config";
import { isToolbarAppItem } from "@/store/panel-config";
import { useResourceMonitorStore } from "@/store/resource-monitor";
import type { SidebarZone } from "@/store/settings-store";
import { useSettingsStore } from "@/store/settings-store";

import { startPanelDrag, toolbarSlotProps } from "./ToolbarZone";
import { TOOLS_BAR_BUTTON_IDLE, TOOLS_BAR_BUTTON_SHAPE, ToolsBarIcon } from "./ToolsBarIcon";

const IDLE_BUTTON = cn(TOOLS_BAR_BUTTON_SHAPE, TOOLS_BAR_BUTTON_IDLE);

/**
 * One item of a side toolbar: a tool panel's toggle, or an app-wide button (notifications,
 * settings), which moves among them the same way. `movable`: whether it can be dragged (not on Home,
 * which has no toolbars of its own to arrange).
 */
export function ToolbarItem({
  id,
  zone,
  movable = true,
}: {
  id: ToolbarItemId;
  zone: SidebarZone;
  movable?: boolean;
}) {
  if (!isToolbarAppItem(id)) return <ToolsBarIcon panelId={id} />;
  return (
    <AppItemSlot id={id} movable={movable}>
      {id === "notifications" ? (
        // Opens toward the window's middle from whichever side it is on
        <NotificationBell className={IDLE_BUTTON} side={zone === "left" ? "right" : "left"} />
      ) : id === "settings" ? (
        <AppItemButton id="settings" Icon={SettingsIcon} label="Settings" />
      ) : (
        <AppItemButton id="resourceMonitor" Icon={ActivityIcon} label="Resource Monitor" />
      )}
    </AppItemSlot>
  );
}

/** An app-wide button's slot in a toolbar: dragged by it like a panel's toggle. */
function AppItemSlot({
  id,
  movable,
  children,
}: {
  id: ToolbarAppItemId;
  movable: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      className="relative"
      {...toolbarSlotProps(id)}
      draggable={movable}
      onDragStart={movable ? (e) => startPanelDrag(e, id, ref.current) : undefined}
    >
      {children}
    </div>
  );
}

/** Whether the dialog of an app-wide button with one (Settings, the Resource Monitor) is open. */
function useDialogOpen(id: "settings" | "resourceMonitor"): boolean {
  const settingsOpen = useSettingsStore((s) => s.isOpen);
  const monitorOpen = useResourceMonitorStore((s) => s.isOpen);
  return id === "settings" ? settingsOpen : monitorOpen;
}

/**
 * An app-wide button opening its dialog, or in its panel mode its app panel, shown pressed while
 * either is open. Pressed for its panel, its background is the toolbar's app panel pill, which
 * slides between the app panels' buttons; for its dialog it paints its own.
 */
function AppItemButton({
  id,
  Icon,
  label,
}: {
  id: "settings" | "resourceMonitor";
  Icon: LucideIcon;
  label: string;
}) {
  const asPanel = useAppPanelsStore((s) => s.modes[id] === "panel");
  const panelOpen = useAppPanelsStore((s) => s.open === id);
  const dialogOpen = useDialogOpen(id);
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...(asPanel ? appPanelToggleProps(panelOpen) : { "aria-pressed": dialogOpen })}
      {...toolbarItemProps(id)}
      className={cn(
        TOOLS_BAR_BUTTON_SHAPE,
        asPanel && panelOpen && "text-primary-foreground hover:text-primary-foreground",
        !asPanel &&
          dialogOpen &&
          "bg-primary text-primary-foreground hover:bg-primary hover:text-primary-foreground",
        !(asPanel ? panelOpen : dialogOpen) && TOOLS_BAR_BUTTON_IDLE,
      )}
      // A click from Enter or Space has no pointer (`detail` 0)
      onClick={(e) =>
        openAppItem(id, { fromPointer: e.detail > 0, onFocusLeft: focusActiveCenterPanel })
      }
    >
      <Icon className="size-[18px]" />
    </button>
  );
}
