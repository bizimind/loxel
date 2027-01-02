/**
 * The tool zones around the editor area: a left column beside it and a bottom row under both. Each
 * zone shows one of its panels (the tools-bar store's active panel), or is collapsed with none; a
 * zone keeps every panel it holds mounted (but hidden) so switching between them, or collapsing the
 * zone, keeps their state. The tools-bar store is the only state: entries,
 * active panels and sizes, persisted per worktree (zone-persistence.ts).
 */
import { type ReactNode, useEffect, useRef, useState } from "react";

import { zonePanels } from "@/components/dockview/panels";
import { WindowCap } from "@/components/panels/WindowCap";
import { PluginZonePanel } from "@/components/plugins/PluginPanel";
import { SidePanelsNotch } from "@/components/tools-bar/SidePanelsNotch";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { cn } from "@/lib/utils";
import { isPluginPanelKey } from "@/plugins/plugin-state";
import { type LayoutKey, layoutWorktree } from "@/store/active-worktree";
import {
  type PanelId,
  type SidebarZone,
  ZONE_INITIAL_SIZES,
  ZONE_MIN_SIZES,
} from "@/store/panel-config";
import {
  showPanelsQueuedForRestore,
  useActiveZonePanel,
  useZonePanels,
  ZONE_PANEL_ATTR,
} from "@/store/tools-bar";
import {
  getCurrentWorktreeToolsBar,
  getWorktreeToolsBar,
  useWorktreeToolsBar,
} from "@/store/worktree-tools-bar";

import { useZonePersistence } from "./zone-persistence";

/** The least the editor area keeps beside the left zone, and above the bottom one. */
const CENTER_MIN_PX = 200;

/** The editor area (`children`) with the shown worktree's tool zones around it. */
export function ZoneLayout({ layoutKey, children }: { layoutKey: LayoutKey; children: ReactNode }) {
  const hydrated = useZonePersistence(layoutKey);

  // Panels asked for while switching to this worktree open once its zones are loaded.
  useEffect(() => {
    if (hydrated) showPanelsQueuedForRestore();
  }, [hydrated, layoutKey]);

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* The editor area keeps its minimum as the window shrinks; the zones give way first, down to
          theirs (they are only clamped to the window's size when resized) */}
      <div className="relative flex flex-1 overflow-hidden" style={{ minHeight: CENTER_MIN_PX }}>
        {hydrated && <Zone zone="left" layoutKey={layoutKey} />}
        <div className="h-full flex-1 overflow-hidden" style={{ minWidth: CENTER_MIN_PX }}>
          {children}
        </div>
        {/* The left zone's toggles, on this row's left edge: placed by its height, above the bottom
            zone. Last, so its drag region cut-out comes after the title row's (window-chrome.css). */}
        <SidePanelsNotch />
      </div>
      {hydrated && <Zone zone="bottom" layoutKey={layoutKey} />}
    </div>
  );
}

/**
 * One zone: its panels and the handle resizing it from the editor area's side. Opening and closing
 * it slides it in and out from the window's edge (window-chrome.css): its size runs between 0 and its own,
 * while its content keeps at least the zone's minimum size and is clipped meanwhile.
 */
function Zone({ zone, layoutKey }: { zone: SidebarZone; layoutKey: LayoutKey }) {
  const panels = useZonePanels(zone);
  const active = useActiveZonePanel(zone);
  const savedSize = useWorktreeToolsBar((s) => s.sidebarSizes[zone]);
  const ref = useRef<HTMLDivElement>(null);
  // The size while the handle is dragged, written to the store once the drag ends.
  const [dragSize, setDragSize] = useState<number | null>(null);

  const open = active !== null;
  const side = zone === "left";
  const size = clampZoneSize(zone, dragSize ?? savedSize, ref.current);
  const min = ZONE_MIN_SIZES[zone];

  const saveSize = (next: number) => {
    setDragSize(null);
    // The layout's own worktree: a drag cut short by a worktree switch ends as this unmounts, when
    // the current worktree is already the next one
    const worktree = layoutWorktree(layoutKey);
    const scoped = worktree ? getWorktreeToolsBar(worktree) : getCurrentWorktreeToolsBar();
    const sizes = scoped.getState().sidebarSizes;
    scoped.setState({ sidebarSizes: { ...sizes, [zone]: clampZoneSize(zone, next, ref.current) } });
  };

  return (
    <div
      ref={ref}
      data-zone={zone}
      data-open={open || undefined}
      // The edge follows the pointer while the handle is dragged, rather than sliding after it
      data-resizing={dragSize !== null || undefined}
      // On the chrome, holding a card like the editor area's (dockview-theme.css). Not clipped
      // itself: its resize handle straddles the edge.
      className="bg-card relative shrink"
      style={
        side
          ? { width: open ? size : 0, minWidth: open ? min : 0 }
          : { height: open ? size : 0, minHeight: open ? min : 0 }
      }
    >
      <div className="zone-clip absolute inset-0 overflow-hidden">
        {/* Anchored to the window's edge, so it slides in from there */}
        <div
          className={cn("absolute flex flex-col", side ? "inset-y-0 left-0" : "inset-x-0 bottom-0")}
          style={side ? { width: "100%", minWidth: min } : { height: "100%", minHeight: min }}
        >
          {/* The left zone starts below the title row the tab rows make, which drags the window above it */}
          {side && <WindowCap />}
          <div data-zone-card className="relative min-h-0 flex-1 overflow-hidden">
            {panels.map((panelId) => {
              const shown = panelId === active;
              return (
                <div
                  key={panelId}
                  {...{ [ZONE_PANEL_ATTR]: panelId }}
                  hidden={!shown}
                  // Focusable from script and by clicks, so a click on nothing focusable in the panel
                  // (its header, empty space) still puts focus in it: focus is where the user is.
                  tabIndex={-1}
                  className="h-full w-full outline-none"
                >
                  <ZonePanel panelId={panelId} shown={shown} />
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {open && (
        <ResizeHandle
          size={size}
          axis={side ? "x" : "y"}
          growsTowardEnd={side}
          label={`Resize the ${zone} panels`}
          className={cn(
            "absolute",
            side ? "top-0 -right-[3px] h-full w-1.5" : "inset-x-0 -top-[3px] h-1.5",
          )}
          onResize={setDragSize}
          onResizeEnd={saveSize}
          onReset={() => saveSize(ZONE_INITIAL_SIZES[zone])}
        />
      )}
    </div>
  );
}

function ZonePanel({ panelId, shown }: { panelId: PanelId; shown: boolean }) {
  // Its page loads when first shown, and then lives in the page pool.
  if (isPluginPanelKey(panelId)) return shown && <PluginZonePanel panelKey={panelId} />;
  const { Component, mountOnlyWhenShown } = zonePanels[panelId];
  return (shown || !mountOnlyWhenShown) && <Component />;
}

/**
 * A zone's size within its bounds: at least the zone's minimum, and at most what leaves the editor
 * area its minimum beside it (or above, for the bottom zone).
 */
function clampZoneSize(zone: SidebarZone, size: number, element: HTMLElement | null): number {
  const min = ZONE_MIN_SIZES[zone];
  const parent = element?.parentElement;
  if (!parent) return Math.max(min, size);
  const room = zone === "bottom" ? parent.clientHeight : parent.clientWidth;
  return Math.max(min, Math.min(size, room - CENTER_MIN_PX));
}
