import { focusAreaProps } from "@/lib/focus-targets";
import { useWorktreeToolsBar } from "@/store/worktree-tools-bar";

import { ToolbarActivePill } from "./ToolbarZone";
import { ToolsBarIcon } from "./ToolsBarIcon";

/**
 * The bottom panels' toggles (Git, Logs), as labeled chips in the status bar: those panels are the
 * project's rather than the worktree's, so they sit with the branch they belong with, apart from
 * the side panels' notch, and stay in the bottom zone in their order (no dragging). A row of its
 * own for keyboard navigation (←/→).
 */
export function BottomPanelChips() {
  const bottomEntries = useWorktreeToolsBar((s) => s.bottomEntries);

  return (
    <div
      className="toolbar-active-scope flex items-center gap-0.5"
      {...focusAreaProps("bottom-bar")}
    >
      <ToolbarActivePill kind="zone" />
      {bottomEntries.map(({ panelId }) => (
        <ToolsBarIcon key={panelId} panelId={panelId} labeled />
      ))}
    </div>
  );
}
