import { useEffect, useRef, useState } from "react";

import { focusAreaProps } from "@/lib/focus-targets";
import { useAppPanelsStore } from "@/store/app-panels";
import { usePanelBadgeStore } from "@/store/panel-badges";
import { isSidebarPanel } from "@/store/panel-config";
import { useWorktreeToolsBar } from "@/store/worktree-tools-bar";

import { ToolbarItem } from "./ToolbarItem";
import { ToolbarActivePill, ToolbarDropSlot, ToolbarZone } from "./ToolbarZone";

/** How long the pointer rests on the grip before the notch opens, so passing over it doesn't. */
const OPEN_DELAY_MS = 90;
/** How long the notch stays open after the pointer leaves, so grazing its edge doesn't close it. */
const CLOSE_DELAY_MS = 80;

/** Whether the pointer means the notch open: after a short rest on it, until a moment after it left. */
function usePointerIntent() {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const settle = (next: boolean, delay: number) => {
    clearTimeout(timer.current);
    if (next === open) return;
    timer.current = setTimeout(() => setOpen(next), delay);
  };

  return {
    open,
    onPointerEnter: () => settle(true, OPEN_DELAY_MS),
    onPointerLeave: () => settle(false, CLOSE_DELAY_MS),
    onPointerDown: () => settle(true, 0),
  };
}

/**
 * The side panels' toggles (the left zone's): a small grip cut into the left edge of the first card,
 * which grows into a notch holding the toggles once the pointer rests on it, while one of them has
 * keyboard focus, or while a panel is dragged (index.css). It sits on the work area's edge, so it cuts
 * into whichever card comes first: a side panel, or the editor area when none is open. The whole
 * notch is the zone's drop target; with no panels in the zone it shows only during a panel drag, as
 * an empty slot to drop one in. The grip carries a dot while a closed panel has a badge, since the
 * toggles' own dots are hidden with them.
 */
export function SidePanelsNotch() {
  const leftEntries = useWorktreeToolsBar((s) => s.leftEntries);
  // The app-wide buttons placed on the left, after the panels
  const appItems = useAppPanelsStore((s) => s.sides.left);
  const activeLeft = useWorktreeToolsBar((s) => s.activeLeftPanel);
  const hasBadge = usePanelBadgeStore((s) =>
    leftEntries.some(
      ({ panelId }) =>
        isSidebarPanel(panelId) && panelId !== activeLeft && (s.counts[panelId] ?? 0) > 0,
    ),
  );
  const { open, ...pointer } = usePointerIntent();
  const count = leftEntries.length + appItems.length;
  const empty = count === 0;

  return (
    <ToolbarZone
      zone="left"
      className="side-notch"
      // The notch's open height fits its items (at least one slot's worth, index.css)
      style={{ "--notch-items": count } as React.CSSProperties}
      data-open={open || undefined}
      data-empty={empty || undefined}
      {...pointer}
      {...focusAreaProps("left-bar")}
    >
      {/* While closed, a margin beside the notch that counts as on it (index.css) */}
      <span className="side-notch-reach" aria-hidden />
      <span className="side-notch-grip" data-badge={hasBadge || undefined} aria-hidden />
      <div className="side-notch-tools toolbar-drop-area toolbar-active-scope">
        <ToolbarActivePill />
        {leftEntries.map((e) => (
          <ToolbarItem key={e.panelId} id={e.panelId} zone="left" />
        ))}
        {appItems.map((id) => (
          <ToolbarItem key={id} id={id} zone="left" />
        ))}
        <ToolbarDropSlot />
      </div>
    </ToolbarZone>
  );
}
