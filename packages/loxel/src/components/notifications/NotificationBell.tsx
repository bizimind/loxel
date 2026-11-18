import { BellIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NotificationDot } from "@/components/ui/notification-dot";
import { appPanelToggleProps, openAppItem } from "@/lib/app-panels";
import { focusActiveCenterPanel } from "@/lib/focus-navigation";
import { toolbarItemProps } from "@/lib/focus-targets";
import { cn } from "@/lib/utils";
import { useAppPanelsStore } from "@/store/app-panels";
import { usePanelNotificationStore } from "@/store/panel-notifications";
import { useUIStore } from "@/store/ui";

import { NotificationList } from "./NotificationList";

/**
 * The notification center's button, in a side toolbar, styled by `className`. By default it opens
 * the notifications as a popover; switched to panel mode (the toggle in their header), it opens and
 * closes them as an app panel instead, in the column beside its toolbar, and shows pressed while
 * that is open.
 */
export function NotificationBell({
  className,
  side = "left",
}: {
  className?: string;
  /** Where the popover opens: toward the window's middle from the toolbar holding the button. */
  side?: "left" | "right";
}) {
  const hasNotifications = usePanelNotificationStore((s) => s.notifications.length > 0);
  const asPanel = useAppPanelsStore((s) => s.modes.notifications === "panel");
  const panelOpen = useAppPanelsStore((s) => s.open === "notifications");
  const [open, setOpen] = useState(false);
  const closeMenu = useCallback(() => setOpen(false), []);

  // Asked to toggle the popover (⌃⇧Space, or switching from the panel, which opens it);
  // switching to the panel closes it.
  const toggles = useUIStore((s) => s.notificationsPopoverToggles);
  const seenToggles = useRef(toggles);
  useEffect(() => {
    if (toggles === seenToggles.current) return;
    seenToggles.current = toggles;
    setOpen((wasOpen) => !wasOpen);
  }, [toggles]);
  useEffect(() => {
    if (asPanel) setOpen(false);
  }, [asPanel]);

  const icon = (
    <>
      <BellIcon className="size-[18px]" />
      {hasNotifications && !panelOpen && <NotificationDot />}
    </>
  );

  if (asPanel) {
    return (
      <button
        type="button"
        className={cn(
          className,
          // Its background is the toolbar's app panel pill (ToolbarActivePill)
          panelOpen && "text-primary-foreground hover:text-primary-foreground hover:bg-transparent",
        )}
        title="Notifications"
        {...appPanelToggleProps(panelOpen)}
        {...toolbarItemProps("notifications")}
        // A click from Enter or Space has no pointer (`detail` 0)
        onClick={(e) =>
          openAppItem("notifications", {
            fromPointer: e.detail > 0,
            onFocusLeft: focusActiveCenterPanel,
          })
        }
      >
        {icon}
      </button>
    );
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        className={className}
        title="Notifications"
        {...toolbarItemProps("notifications")}
      >
        {icon}
      </DropdownMenuTrigger>

      {/* Opens beside the bar, its top on the button's */}
      <DropdownMenuContent side={side} align="start" sideOffset={6} className="w-80">
        <NotificationList mode="popover" onNavigate={closeMenu} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
