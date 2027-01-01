import { ActivityIcon, type LucideIcon, SettingsIcon } from "lucide-react";
import { type ReactNode, useRef } from "react";

import { NotificationBell } from "@/components/notifications/NotificationBell";
import { appPanelToggleProps, openAppItem } from "@/lib/app-panels";
import { focusActiveCenterPanel } from "@/lib/focus-navigation";
import { toolbarItemProps } from "@/lib/focus-targets";
import { cn } from "@/lib/utils";
import { type PluginPanelKey, isPluginPanelKey } from "@/plugins/plugin-state";
import { useAppPanelsStore } from "@/store/app-panels";
import type { ToolbarAppItemId, ToolbarItemId } from "@/store/panel-config";
import { isToolbarAppItem } from "@/store/panel-config";
import { pluginIcon } from "@/store/plugin-icons";
import { usePluginPanel } from "@/store/plugins";
import { useResourceMonitorStore } from "@/store/resource-monitor";
import { useSettingsStore } from "@/store/settings-store";

import { startToolbarItemDrag, toolbarSlotProps } from "./ToolbarZone";
import {
  handleToolbarKey,
  TOOLS_BAR_BUTTON_IDLE,
  TOOLS_BAR_BUTTON_SHAPE,
  ToolsBarIcon,
} from "./ToolsBarIcon";

const IDLE_BUTTON = cn(TOOLS_BAR_BUTTON_SHAPE, TOOLS_BAR_BUTTON_IDLE);

/**
 * One item of a side toolbar: a tool panel's toggle in the left one, or an app-wide button
 * (notifications, settings) in the right one, which reorders among the others the same way.
 */
export function ToolbarItem({ id }: { id: ToolbarItemId }) {
  if (!isToolbarAppItem(id)) return <ToolsBarIcon panelId={id} />;
  return (
    <AppItemSlot id={id}>
      {isPluginPanelKey(id) ? (
        <PluginAppButton id={id} />
      ) : id === "notifications" ? (
        <NotificationBell className={IDLE_BUTTON} />
      ) : id === "settings" ? (
        <AppItemButton id="settings" Icon={SettingsIcon} label="Settings" />
      ) : (
        <AppItemButton id="resourceMonitor" Icon={ActivityIcon} label="Resource Monitor" />
      )}
    </AppItemSlot>
  );
}

/** The button of a plugin's app-wide panel. */
function PluginAppButton({ id }: { id: PluginPanelKey }) {
  const panel = usePluginPanel(id)?.panel;
  return <AppItemButton id={id} Icon={pluginIcon(panel?.icon)} label={panel?.title ?? "Plugin"} />;
}

/** An app-wide button's slot in the right toolbar: dragged by it like a panel's toggle. */
function AppItemSlot({ id, children }: { id: ToolbarAppItemId; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={ref}
      className="relative"
      {...toolbarSlotProps(id)}
      draggable
      onDragStart={(e) => startToolbarItemDrag(e, id, ref.current)}
      // Before the button's own keys: a closed menu's trigger would open it on ↓. Not the keys of
      // what the button opened, which come here through React.
      onKeyDownCapture={(e) => {
        const button = e.target as HTMLElement;
        if (!ref.current?.contains(button) || button.ariaExpanded === "true") return;
        handleToolbarKey(e);
        if (e.defaultPrevented) e.stopPropagation();
      }}
    >
      {children}
    </div>
  );
}

type ButtonItemId = Exclude<ToolbarAppItemId, "notifications">;

/** Whether the dialog of an app-wide button with one (Settings, the Resource Monitor) is open. */
function useDialogOpen(id: ButtonItemId): boolean {
  const settingsOpen = useSettingsStore((s) => s.isOpen);
  const monitorOpen = useResourceMonitorStore((s) => s.isOpen);
  if (isPluginPanelKey(id)) return false;
  return id === "settings" ? settingsOpen : monitorOpen;
}

/**
 * An app-wide button opening its dialog, or in its panel mode its app panel, shown pressed while
 * either is open. Pressed for its panel, its background is the toolbar's app panel pill, which
 * slides between the app panels' buttons; for its dialog it paints its own.
 */
function AppItemButton({ id, Icon, label }: { id: ButtonItemId; Icon: LucideIcon; label: string }) {
  const asPanel = useAppPanelsStore((s) => isPluginPanelKey(id) || s.modes[id] === "panel");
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
