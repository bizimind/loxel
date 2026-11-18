import { ActivityIcon, BellIcon, type LucideIcon, SettingsIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { PanelErrorBoundary } from "@/components/dockview/panel-error-boundary";
import { NotificationList } from "@/components/notifications/NotificationList";
import { WindowCap } from "@/components/panels/WindowCap";
import { ResourceMonitorPanel } from "@/components/resource-monitor/ResourceMonitorPanel";
import { SettingsPanel } from "@/components/settings/SettingsPanel";
import { ResizeHandle } from "@/components/ui/resize-handle";
import { appPanelProps } from "@/lib/app-panels";
import { registerPanelFocus } from "@/lib/panel-focus";
import { cn } from "@/lib/utils";
import {
  APP_PANEL_WIDTHS,
  type AppPanelId,
  appPanelWidth,
  useAppPanelsStore,
} from "@/store/app-panels";
import { useWorktreeToolsBar } from "@/store/worktree-tools-bar";
import { useWorktreeStore } from "@/store/worktrees";

/** How long the column takes to slide shut (index.css `--zone-slide`), keeping its panel meanwhile. */
const SLIDE_MS = 220;

/** How long a panel switched away from takes to fade out (index.css `.app-panel-leaving`). */
const FADE_MS = 160;

/** The least the rest of the window keeps beside the column. */
const REST_MIN_PX = 480;

const APP_PANELS: Record<AppPanelId, { Icon: LucideIcon; content: () => ReactNode }> = {
  notifications: { Icon: BellIcon, content: () => <NotificationList mode="panel" /> },
  settings: { Icon: SettingsIcon, content: () => <SettingsPanel /> },
  resourceMonitor: { Icon: ActivityIcon, content: () => <ResourceMonitorPanel /> },
};

/** The side of the window the column shows the open app panel on (see `appPanelSide`). */
function useOpenSide(open: AppPanelId | null): "left" | "right" | null {
  const hasToolbars = useWorktreeStore((s) => s.activeWorktree !== null);
  const onLeft = useWorktreeToolsBar(
    (s) => open !== null && s.leftEntries.some((e) => e.panelId === open),
  );
  if (open === null) return null;
  return hasToolbars && onLeft ? "left" : "right";
}

/**
 * The app panel column on one side of the window (store/app-panels.ts): beside the toolbar holding
 * the open app panel's button, outside the worktree's zones, so a worktree switch keeps it as it
 * is, on the app-wide slab (AppScope). It slides in and out from the window's edge like a zone
 * (index.css), and is resized from its inner edge, each panel keeping its own width. Its panel is
 * mounted only while shown (and while the column slides shut, inert): the Resource Monitor
 * collects data only while it is open.
 */
export function AppPanelColumn({ side }: { side: "left" | "right" }) {
  const open = useAppPanelsStore((s) => s.open);
  const shown = useOpenSide(open) === side ? open : null;
  // The panel shown last, kept while the column slides shut. Set as it renders, so the panel stays
  // mounted from the first render without it (remounting would focus what mounts with focus).
  const [rendered, setRendered] = useState<AppPanelId | null>(shown);
  // The panel switched away from, fading out over the one switched to as that fades in.
  const [leaving, setLeaving] = useState<AppPanelId | null>(null);
  if (shown !== null && shown !== rendered) {
    if (rendered !== null) setLeaving(rendered);
    setRendered(shown);
  }
  useEffect(() => {
    if (leaving === null) return;
    const timer = setTimeout(() => setLeaving(null), FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  useEffect(() => {
    if (shown !== null) return;
    const timer = setTimeout(() => setRendered(null), SLIDE_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const id = shown ?? rendered;
  const savedWidth = useAppPanelsStore((s) => (id ? appPanelWidth(s, id) : 0));
  // The width while the handle is dragged, written to the store once the drag ends.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const min = id ? APP_PANEL_WIDTHS[id].min : 0;
  const width = clampWidth(dragWidth ?? savedWidth, min);

  const saveWidth = (next: number) => {
    setDragWidth(null);
    if (id) useAppPanelsStore.getState().setWidth(id, clampWidth(next, min));
  };

  // Asked for focus (its button, ⌃⇧+arrow), the panel itself takes it, as a click on a tool panel's
  // header does; Tab goes on into it.
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shown) return;
    return registerPanelFocus(shown, () => {
      contentRef.current?.focus({ preventScroll: true });
      return document.activeElement === contentRef.current;
    });
  }, [shown]);

  return (
    <div
      data-zone="app"
      data-app-column={side}
      data-open={shown ? "" : undefined}
      data-resizing={dragWidth !== null || undefined}
      className="relative shrink-0"
      style={{ width: shown ? width : 0, minWidth: shown ? min : 0 }}
    >
      <div className="zone-clip absolute inset-0 overflow-hidden">
        {/* Anchored to the window's edge, so it slides in from there. On the slab itself, no card
            (AppScope, index.css): on the right its header is in the title row's height; on the left
            the title row holds the window's controls, so the panel starts under it. */}
        <div
          // Ending a gutter above the window's bottom, as the worktree's cards do
          className={cn(
            "absolute inset-y-0 flex flex-col pb-(--gutter)",
            side === "left" ? "left-0" : "right-0",
          )}
          style={{ width: "100%", minWidth: min }}
        >
          {side === "left" && <WindowCap />}
          <div className="relative min-h-0 flex-1">
            {/* Keyed by panel, so the one switched away from keeps its instance while it fades
                out over the next, which fades in */}
            {[leaving, id].map((layerId) => {
              if (!layerId || (layerId === leaving && layerId === id)) return null;
              const layer = APP_PANELS[layerId];
              // Not while the column slides shut: the panel may be opening on the other side,
              // where focus and lookups by its id must go
              const isCurrent = shown !== null && layerId === shown;
              return (
                <div
                  key={layerId}
                  {...(isCurrent ? appPanelProps(layerId) : { "aria-hidden": true, inert: true })}
                  className={cn(
                    "absolute inset-0",
                    isCurrent ? "app-panel-entering" : "app-panel-leaving",
                  )}
                >
                  <PanelErrorBoundary panelName={layerId} Icon={layer.Icon} center={false}>
                    <div
                      ref={isCurrent ? contentRef : undefined}
                      // Focusable from script and by clicks, so a click on nothing focusable in it
                      // still puts focus in it: focus is where the user is. Inside the panel's
                      // element rather than on it, so a request for the panel's focus sees it
                      // taken (panel-focus.ts) and doesn't come back for it later.
                      tabIndex={isCurrent ? -1 : undefined}
                      className="flex h-full w-full flex-col overflow-hidden outline-none"
                    >
                      {layer.content()}
                    </div>
                  </PanelErrorBoundary>
                </div>
              );
            })}
          </div>
        </div>
      </div>
      {shown && (
        <ResizeHandle
          size={width}
          axis="x"
          growsTowardEnd={side === "left"}
          label="Resize the app panel"
          className={cn(
            "absolute top-0 h-full w-1.5",
            side === "left" ? "-right-[3px]" : "-left-[3px]",
          )}
          onResize={setDragWidth}
          onResizeEnd={saveWidth}
          onReset={() => saveWidth(APP_PANEL_WIDTHS[shown].initial)}
        />
      )}
    </div>
  );
}

/** A width within the panel's minimum and what leaves the rest of the window its own. */
function clampWidth(width: number, min: number): number {
  return Math.max(min, Math.min(width, window.innerWidth - REST_MIN_PX));
}
