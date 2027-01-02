import { ConnectionIndicator } from "@/components/panels/ConnectionIndicator";
import { UpdateIndicator } from "@/components/panels/UpdateIndicator";
import { WindowCap } from "@/components/panels/WindowCap";
import { focusAreaProps } from "@/lib/focus-targets";
import { useShownWorktree } from "@/queries/use-scope";
import { appItemsNow, useAppPanelsStore } from "@/store/app-panels";
import { usePluginsStore } from "@/store/plugins";

import { ToolbarItem } from "./ToolbarItem";
import { ToolbarActivePill, ToolbarDropSlot, ToolbarZone } from "./ToolbarZone";
import { TOOLS_BAR_BUTTON_SHAPE } from "./ToolsBarIcon";
const showDevBadge = import.meta.env.DEV && import.meta.env.VITE_SCREENSHOT !== "1";

/**
 * The right edge of the window, as narrow as its buttons: at its top, the app-wide buttons, in the
 * same order in every worktree and on Home, which reorder by drag within it. Home, with no status
 * bar, shows the connection and update indicators above them.
 */
export function RightToolsBar() {
  // A restored worktree waiting for the project list shows no worktree yet
  const hasWorktree = Boolean(useShownWorktree());
  const order = useAppPanelsStore((s) => s.order);
  const plugins = usePluginsStore();

  return (
    <div
      // On the app-wide slab (AppScope), which draws its surface
      className="flex w-10 shrink-0 flex-col"
      {...focusAreaProps("right-bar")}
    >
      <WindowCap className="flex items-center justify-center">
        {showDevBadge && <span className="text-[10px] font-semibold text-red-300">DEV</span>}
      </WindowCap>
      <div className="flex flex-1 flex-col items-center gap-1 pt-1">
        {!hasWorktree && (
          <>
            <ConnectionIndicator className={TOOLS_BAR_BUTTON_SHAPE} />
            <UpdateIndicator className={TOOLS_BAR_BUTTON_SHAPE} />
          </>
        )}
        <ToolbarZone
          toolbar="right"
          className="toolbar-drop-area toolbar-active-scope flex flex-col items-center gap-1"
        >
          <ToolbarActivePill kind="app" />
          {appItemsNow(order, plugins).map((id) => (
            <ToolbarItem key={id} id={id} />
          ))}
          <ToolbarDropSlot />
        </ToolbarZone>
      </div>
    </div>
  );
}
