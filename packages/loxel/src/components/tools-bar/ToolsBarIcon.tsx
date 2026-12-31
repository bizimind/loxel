import { useCallback, useRef } from "react";

import { NotificationDot } from "@/components/ui/notification-dot";
import { focusActiveCenterPanel, moveFocus, toggleSidebarPanel } from "@/lib/focus-navigation";
import { toolbarPanelProps } from "@/lib/focus-targets";
import { cn } from "@/lib/utils";
import type { MoveDirection } from "@/store/layout-actions";
import { usePanelBadgeStore } from "@/store/panel-badges";
import type { PanelId } from "@/store/panel-config";
import { getPanelIcon, getPanelLabel, getSidebarPanelDef } from "@/store/panel-config";
import { ACTIVE_PANEL_KEY, isSidebarPanelOpen } from "@/store/tools-bar";
import { useWorktreeToolsBar } from "@/store/worktree-tools-bar";

import { startToolbarItemDrag, toolbarSlotProps } from "./ToolbarZone";

/** A tools bar button's shape; `ToolsBarIcon` and the right bar's app-wide buttons share it. */
export const TOOLS_BAR_BUTTON_SHAPE =
  "corner-superellipse focus-visible:ring-ring relative flex size-8 items-center justify-center rounded-2xl transition-colors outline-none focus-visible:ring-2";
/** A tools bar button that is not pressed. */
export const TOOLS_BAR_BUTTON_IDLE = "text-muted-foreground hover:text-foreground hover:bg-muted";
/** The labeled variant: a chip, as the bottom panels' toggles in the status bar are. */
const CHIP_SHAPE =
  "focus-visible:ring-ring relative flex h-[18px] items-center gap-1 rounded-full px-2 text-[11px] font-medium transition-colors outline-none focus-visible:ring-2";

const ARROW_DIRECTIONS: Partial<Record<string, MoveDirection>> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

/**
 * A toolbar button's keys: the arrows move like ⌃⇧+arrow (a column of buttons walks with ↑/↓, a
 * `row` with ←/→ and ↑ to the center), and Escape returns focus to the center.
 */
export function handleToolbarKey(e: React.KeyboardEvent, { row = false } = {}): void {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  const direction = ARROW_DIRECTIONS[e.key];
  const walks = row ? direction !== "down" : direction === "up" || direction === "down";
  if (direction && walks) {
    e.preventDefault();
    moveFocus(direction);
  } else if (e.key === "Escape") {
    e.preventDefault();
    focusActiveCenterPanel();
  }
}

/**
 * Self-contained toolbar icon. Only requires `panelId` — everything
 * else (icon, label, active state, zone, click/drag behavior) is
 * derived from the panel's definition and the store.
 *
 * Keyboard: Enter/Space toggle the panel (focusing it when it opens); the rest is
 * `handleToolbarKey`'s.
 *
 * `labeled` draws it as a chip with the panel's name beside its icon.
 */
export function ToolsBarIcon({
  panelId,
  labeled = false,
}: {
  panelId: PanelId;
  labeled?: boolean;
}) {
  const { zone } = getSidebarPanelDef(panelId);
  const isActive = useWorktreeToolsBar((s) => s[ACTIVE_PANEL_KEY[zone]] === panelId);
  // The left zone's toggles reorder in the notch; the bottom zone's chips stay put
  const movable = zone === "left";
  const hasBadge = usePanelBadgeStore((s) => (s.counts[panelId] ?? 0) > 0);

  const Icon = getPanelIcon(panelId);
  const label = getPanelLabel(panelId);
  const dragImageRef = useRef<HTMLDivElement>(null);

  const handleDragStart = useCallback(
    (e: React.DragEvent) => startToolbarItemDrag(e, panelId, dragImageRef.current),
    [panelId],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => handleToolbarKey(e, { row: labeled }),
    [labeled],
  );

  if (!Icon) return null;

  return (
    <div ref={dragImageRef} className="relative" {...toolbarSlotProps(panelId)}>
      <button
        className={cn(
          labeled ? CHIP_SHAPE : TOOLS_BAR_BUTTON_SHAPE,
          // Its background is the toolbar's active pill, which slides between its buttons
          isActive ? "text-primary-foreground" : TOOLS_BAR_BUTTON_IDLE,
        )}
        onClick={(e) => {
          // A click from Enter or Space has no pointer (`detail` 0)
          const pointer = e.detail > 0;
          toggleSidebarPanel(panelId, { fromPointer: pointer });
          // A click that closes the panel leaves the toggle focused (the notch's would keep it
          // open); hand focus back to the editor area, as closing a focused panel does.
          if (pointer && !isSidebarPanelOpen(panelId)) focusActiveCenterPanel();
        }}
        onKeyDown={handleKeyDown}
        draggable={movable}
        onDragStart={movable ? handleDragStart : undefined}
        title={label}
        aria-pressed={isActive}
        {...toolbarPanelProps(panelId)}
      >
        <Icon className={labeled ? "size-3.5" : "size-[18px]"} />
        {labeled && label}
      </button>
      {hasBadge && !isActive && <NotificationDot />}
    </div>
  );
}
