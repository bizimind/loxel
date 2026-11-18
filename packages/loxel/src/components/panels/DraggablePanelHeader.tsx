import type { ReactNode } from "react";
import { useCallback, useRef } from "react";

import { startPanelDrag } from "@/components/tools-bar/ToolbarZone";
import { cn } from "@/lib/utils";
import { type PanelId, isMovablePanel } from "@/store/panel-config";

/** Controls a header holds whose own press-and-drag must not start a panel drag. */
const HEADER_CONTROLS = "input, textarea, button, select";

/**
 * Panel header that doubles as a drag handle for moving the panel to another zone.
 * Starts the same panel drag as ToolsBarIcon, so a zone or a toolbar it is dropped on takes the panel.
 */
export function DraggablePanelHeader({
  panelId,
  children,
  className,
  ...rest
}: { panelId: PanelId; children: ReactNode; className?: string } & Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "className" | "children" | "draggable" | "onPointerDown" | "onDragStart"
>) {
  const dragImageRef = useRef<HTMLDivElement>(null);
  // Only the side panels move between zones; the bottom zone's header is a plain header.
  const movable = isMovablePanel(panelId);

  // A press on a control the header holds (a button, a text field) is that control's: suspend the
  // header's dragging for that press, so the gesture never becomes a panel drag. Suspending rather
  // than cancelling the dragstart matters: a cancelled dragstart gets no dragend, and window-level
  // drag tracking (BrowserPagePool's) would be left thinking a drag is still in progress.
  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const pressed = e.target;
    const onControl = pressed instanceof Element && pressed.closest(HEADER_CONTROLS) !== null;
    e.currentTarget.setAttribute("draggable", String(!onControl));
  }, []);

  const handleDragStart = useCallback(
    (e: React.DragEvent) => {
      // A drag of something inside the header (selected text in a field, or content portalled out
      // of its React tree) is that element's own drag; leave it alone.
      if (e.target !== e.currentTarget) return;
      startPanelDrag(e, panelId, dragImageRef.current);
    },
    [panelId],
  );

  return (
    <div
      {...rest}
      ref={dragImageRef}
      className={cn("shrink-0", movable && "cursor-grab active:cursor-grabbing", className)}
      draggable={movable}
      onPointerDown={movable ? handlePointerDown : undefined}
      onDragStart={movable ? handleDragStart : undefined}
    >
      {children}
    </div>
  );
}
