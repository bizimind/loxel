import { BellIcon } from "lucide-react";
import { useMemo } from "react";

import { AppPanelHeader } from "@/components/app-panels/AppPanelHeader";
import { AppPanelModeToggle } from "@/components/app-panels/AppPanelModeToggle";
import { PANEL_HEADER_BUTTON } from "@/components/panels/PanelHeader";
import { cn } from "@/lib/utils";
import { usePanelNotificationStore } from "@/store/panel-notifications";

import { groupNotifications } from "./notification-groups";
import { NotificationItem } from "./NotificationItem";
import { NotificationSiteGroup } from "./NotificationSiteGroup";

/**
 * The notification center's content: its header (Clear all, and the toggle between opening as a
 * popover and as a side panel) and its list, shown by the bell's popover (`mode` "popover") and by
 * the notifications panel (`mode` "panel"). `onNavigate` runs when a notification is followed (the
 * popover closes).
 */
export function NotificationList({
  mode,
  onNavigate,
}: {
  mode: "popover" | "panel";
  onNavigate?: () => void;
}) {
  const notifications = usePanelNotificationStore((s) => s.notifications);
  const hasNotifications = notifications.length > 0;
  const entries = useMemo(() => groupNotifications(notifications), [notifications]);
  const panel = mode === "panel";
  // The popover's; the panel's is one of its header's buttons
  const clearAll = hasNotifications && (
    <button
      // The popover can open with this focused; light gives it a padded button look
      // and an accent ring in place of the browser's default outline.
      className="text-muted-foreground hover:text-foreground not-dark:text-foreground not-dark:bg-muted not-dark:hover:bg-secondary not-dark:hover:text-foreground not-dark:focus-visible:ring-ring/60 text-[10px] not-dark:-my-0.5 not-dark:rounded not-dark:px-1.5 not-dark:py-0.5 not-dark:text-[11px] not-dark:outline-none not-dark:focus-visible:ring-1"
      onClick={() => usePanelNotificationStore.getState().dismissAll()}
    >
      Clear all
    </button>
  );

  return (
    <div className={cn("flex flex-col", panel && "h-full")}>
      {panel ? (
        <AppPanelHeader id="notifications" title="Notifications" Icon={BellIcon}>
          {hasNotifications && (
            <button
              type="button"
              className={cn(PANEL_HEADER_BUTTON, "px-2 text-xs")}
              onClick={() => usePanelNotificationStore.getState().dismissAll()}
            >
              Clear all
            </button>
          )}
        </AppPanelHeader>
      ) : (
        <div className="not-dark:border-border flex shrink-0 items-center gap-1.5 px-2 py-1.5 not-dark:mb-1 not-dark:border-b not-dark:pb-2">
          <span className="text-foreground text-xs font-medium">Notifications</span>
          <div className="flex-1" />
          {clearAll}
          <AppPanelModeToggle id="notifications" className="-my-0.5" />
        </div>
      )}

      {hasNotifications ? (
        <div
          className={cn(
            "not-dark:divide-border/60 overflow-y-auto not-dark:divide-y",
            panel ? "min-h-0 flex-1 px-1" : "max-h-96",
          )}
        >
          {entries.map((entry) =>
            entry.kind === "single" ? (
              <NotificationItem
                key={entry.key}
                notification={entry.notification}
                onNavigate={onNavigate}
              />
            ) : (
              <NotificationSiteGroup
                key={entry.key}
                notifications={entry.notifications}
                onNavigate={onNavigate}
              />
            ),
          )}
        </div>
      ) : (
        <div
          className={cn(
            "text-muted-foreground text-center text-xs",
            panel ? "flex flex-1 items-center justify-center px-4" : "px-2 py-6",
          )}
        >
          No notifications
        </div>
      )}
    </div>
  );
}
