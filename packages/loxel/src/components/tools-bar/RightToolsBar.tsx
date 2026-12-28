import { ConnectionIndicator } from "@/components/panels/ConnectionIndicator";
import { UpdateIndicator } from "@/components/panels/UpdateIndicator";
import { WindowCap } from "@/components/panels/WindowCap";
import { focusAreaProps } from "@/lib/focus-targets";
import { useShownWorktree } from "@/queries/use-scope";
import { useAppPanelsStore } from "@/store/app-panels";
import { useWorktreeToolsBar } from "@/store/worktree-tools-bar";

import { ToolbarItem } from "./ToolbarItem";
import { ToolbarActivePill, ToolbarDropSlot, ToolbarZone } from "./ToolbarZone";
import { TOOLS_BAR_BUTTON_SHAPE } from "./ToolsBarIcon";
const showDevBadge = import.meta.env.DEV && import.meta.env.VITE_SCREENSHOT !== "1";

/**
 * The right edge of the window, as narrow as its buttons: at its top, the right toolbar's items
 * while a worktree is active (the right zone's panels, then the app-wide buttons placed on this
 * side), the drop area for moving items here. Home, with no toolbars of its own, shows every
 * app-wide button, after the connection and update indicators (shown here where there is no status
 * bar for them).
 */
export function RightToolsBar() {
  // A restored worktree waiting for the project list shows no zone yet, as there is no layout
  const hasWorktree = Boolean(useShownWorktree());
  const rightEntries = useWorktreeToolsBar((s) => s.rightEntries);
  const sides = useAppPanelsStore((s) => s.sides);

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
        {hasWorktree ? (
          <ToolbarZone
            zone="right"
            className="toolbar-drop-area toolbar-active-scope flex flex-col items-center gap-1"
          >
            <ToolbarActivePill />
            {rightEntries.map((e) => (
              <ToolbarItem key={e.panelId} id={e.panelId} zone="right" />
            ))}
            {sides.right.map((id) => (
              <ToolbarItem key={id} id={id} zone="right" />
            ))}
            <ToolbarDropSlot />
          </ToolbarZone>
        ) : (
          <>
            <ConnectionIndicator className={TOOLS_BAR_BUTTON_SHAPE} />
            <UpdateIndicator className={TOOLS_BAR_BUTTON_SHAPE} />
            <div className="toolbar-active-scope flex flex-col items-center gap-1">
              <ToolbarActivePill />
              {[...sides.right, ...sides.left].map((id) => (
                <ToolbarItem key={id} id={id} zone="right" movable={false} />
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
