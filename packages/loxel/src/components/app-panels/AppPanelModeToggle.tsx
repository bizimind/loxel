import { PanelRightIcon } from "lucide-react";

import { switchAppPanelMode } from "@/lib/app-panels";
import { cn } from "@/lib/utils";
import type { OwnAppItemId } from "@/store/panel-config";

/**
 * The button in an app panel's popover or dialog switching it to its panel mode, in the app panel
 * column (the panel's header switches it back, AppPanelHeader).
 */
export function AppPanelModeToggle({ id, className }: { id: OwnAppItemId; className?: string }) {
  return (
    <button
      type="button"
      className={cn(
        "text-muted-foreground hover:text-foreground hover:bg-muted focus-visible:ring-ring rounded p-0.5 outline-none focus-visible:ring-1",
        className,
      )}
      title="Open as a panel"
      aria-label="Open as a panel"
      onClick={() => switchAppPanelMode(id, "panel")}
    >
      <PanelRightIcon className="size-3.5" />
    </button>
  );
}
