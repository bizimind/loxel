import { RotateCwIcon, UnplugIcon } from "lucide-react";
import { useSyncExternalStore } from "react";

import { wsClient } from "@/api/client";
import { cn } from "@/lib/utils";

const RECONNECTING_TITLE =
  "Reconnecting… Lost the connection to the Loxel server. Loxel reconnects by itself and catches up; click to try now.";
const EXPIRED_TITLE =
  "Loxel's server restarted and no longer accepts this window. Click to reload it and reconnect.";

/**
 * Shown while the connection to the Loxel server is down: in the status bar, with its state in
 * words (`labeled`), or in the right tools bar where there is no status bar (Home). It comes back
 * by itself and the window then catches up; clicking tries again now instead of waiting. When the
 * server no longer accepts the window, only a reload reconnects it, which clicking does.
 */
export function ConnectionIndicator({
  className,
  labeled = false,
}: {
  className?: string;
  labeled?: boolean;
}) {
  const iconClass = labeled ? "size-3.5" : "size-[18px]";
  const state = useSyncExternalStore(wsClient.onConnectionStateChange, wsClient.getConnectionState);
  if (state === "expired") {
    return (
      <button
        type="button"
        className={cn("text-warning hover:bg-muted", className)}
        onClick={() => window.location.reload()}
        title={EXPIRED_TITLE}
        aria-label="Server restarted, reload to reconnect"
      >
        <RotateCwIcon className={iconClass} aria-hidden />
        {labeled && "Server restarted, reload"}
      </button>
    );
  }
  if (state !== "reconnecting") return null;

  return (
    <button
      type="button"
      className={cn("text-warning hover:bg-muted animate-pulse", className)}
      onClick={() => wsClient.retryNow()}
      title={RECONNECTING_TITLE}
      aria-label="Reconnecting…"
    >
      <UnplugIcon className={iconClass} aria-hidden />
      {labeled && "Reconnecting…"}
    </button>
  );
}
