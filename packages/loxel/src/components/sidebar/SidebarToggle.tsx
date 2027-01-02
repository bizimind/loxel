import { PanelLeftCloseIcon, PanelLeftOpenIcon } from "lucide-react";

import {
  SIDEBAR_TOGGLE_HEIGHT_PX,
  SIDEBAR_TOGGLE_PX,
  useWindowControls,
} from "@/hooks/useWindowControls";
import { toggleWorktreeSidebar } from "@/lib/focus-navigation";
import { useProjectStore } from "@/store/projects";

/**
 * The worktree sidebar's toggle, in the window's title row right after the traffic lights. It is
 * placed on the window rather than in a column: with the sidebar collapsed, the columns under the
 * traffic lights leave it no room, so it stays put whichever state the sidebar is in.
 */
export function SidebarToggle() {
  const expanded = useProjectStore((s) => s.sidebarExpanded);
  const { toggleLeft, toggleTop } = useWindowControls();
  return (
    <button
      type="button"
      className="text-muted-foreground hover:text-foreground hover:bg-foreground/8 corner-superellipse focus-visible:ring-ring fixed z-10 flex cursor-pointer items-center justify-center rounded-lg transition-colors outline-none focus-visible:ring-2"
      style={{
        left: toggleLeft,
        top: toggleTop,
        width: SIDEBAR_TOGGLE_PX,
        height: SIDEBAR_TOGGLE_HEIGHT_PX,
        WebkitAppRegion: "no-drag",
      }}
      onClick={toggleWorktreeSidebar}
      title={expanded ? "Collapse sidebar" : "Expand sidebar"}
      aria-expanded={expanded}
    >
      {expanded ? (
        <PanelLeftCloseIcon className="size-4.5" />
      ) : (
        <PanelLeftOpenIcon className="size-4.5" />
      )}
    </button>
  );
}
