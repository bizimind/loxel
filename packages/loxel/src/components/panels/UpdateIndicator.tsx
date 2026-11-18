import { CircleArrowUpIcon } from "lucide-react";

import { restartsTerminalsOf, terminalRestartWarning } from "@/lib/update-terminal-restart";
import { cn } from "@/lib/utils";
import { useRunningTerminals } from "@/queries/use-running-terminals";
import { useUpdateStatus } from "@/queries/use-update-status";
import { useSettingsStore } from "@/store/settings-store";

/**
 * Shown while an update is available; opens Settings > General. In the status bar it says so in
 * words (`labeled`), in the right tools bar (Home, which has no status bar) it is an icon. A
 * warning marks an update that restarts running terminals.
 */
export function UpdateIndicator({
  className,
  labeled = false,
}: {
  className?: string;
  labeled?: boolean;
}) {
  const status = useUpdateStatus();
  const restartsTerminals = restartsTerminalsOf(status);
  const running = useRunningTerminals({ enabled: restartsTerminals !== false });
  const warning = terminalRestartWarning(restartsTerminals, running?.length ?? 0);

  const hasUpdate =
    status?.state === "available" || status?.state === "ready" || status?.state === "downloading";
  if (!hasUpdate) return null;

  return (
    <button
      type="button"
      className={cn("text-link hover:text-link/80 hover:bg-muted", className)}
      onClick={() => useSettingsStore.getState().openSettings("general")}
      title={warning ? `Update available. ${warning}` : "Update available"}
      aria-label="Update available"
    >
      <CircleArrowUpIcon className={labeled ? "size-3.5" : "size-[18px]"} aria-hidden />
      {labeled && "Update"}
      {warning && (
        <span
          className="bg-warning absolute -top-0.5 -right-0.5 size-2.5 rounded-full"
          aria-label={warning}
        />
      )}
    </button>
  );
}
