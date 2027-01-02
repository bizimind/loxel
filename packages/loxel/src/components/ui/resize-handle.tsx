/**
 * Drag handle on the edge of a resizable column or row (the worktree sidebar, a tool zone). Reports
 * live sizes while dragging and commits the final size once when the drag ends, so a persisted
 * store is written once per drag rather than on every pointer move. Like dockview's sashes it has
 * no visible hover or drag state — only the resize cursor. Position it with `className`.
 */
import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

interface ResizeHandleProps {
  /** Width (`axis` x) or height (`axis` y) at the start of a drag. */
  size: number;
  /** x resizes a column from its side edge, y a row from its top or bottom edge. */
  axis: "x" | "y";
  /**
   * Whether the size grows as the pointer moves toward the end of the axis (right, down): a
   * handle on a right or bottom edge, as opposed to a left or top one.
   */
  growsTowardEnd: boolean;
  /** Called on every pointer move with the unclamped proposed size. */
  onResize: (size: number) => void;
  /** Called once when the drag ends (release, cancel, lost capture, or unmount). */
  onResizeEnd: (size: number) => void;
  /** Double-click resets the size. */
  onReset: () => void;
  /** What it resizes, for assistive technology ("Resize sidebar"). */
  label: string;
  className?: string;
}

interface DragState {
  start: number;
  startSize: number;
  /** Last size derived from a real pointer position — committed when the drag ends. */
  lastSize: number;
}

export function ResizeHandle({
  size,
  axis,
  growsTowardEnd,
  onResize,
  onResizeEnd,
  onReset,
  label,
  className,
}: ResizeHandleProps) {
  const dragRef = useRef<DragState | null>(null);

  const onResizeEndRef = useRef(onResizeEnd);
  useEffect(() => {
    onResizeEndRef.current = onResizeEnd;
  }, [onResizeEnd]);

  // The handle unmounts when what it resizes collapses; finish an in-flight drag so the parent
  // does not keep a stale live size.
  useEffect(
    () => () => {
      const drag = dragRef.current;
      if (!drag) return;
      dragRef.current = null;
      onResizeEndRef.current(drag.lastSize);
    },
    [],
  );

  const pointerAt = (e: React.PointerEvent) => (axis === "x" ? e.clientX : e.clientY);
  const trackPointer = (drag: DragState, at: number) => {
    const moved = at - drag.start;
    drag.lastSize = drag.startSize + (growsTowardEnd ? moved : -moved);
  };

  /** Idempotent: pointerup/pointercancel and the lostpointercapture that follows both land here. */
  const finishDrag = () => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    onResizeEnd(drag.lastSize);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Prevent text selection while dragging
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { start: pointerAt(e), startSize: size, lastSize: size };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    // Button released without a pointerup reaching us (e.g. window lost focus)
    if (e.buttons === 0) {
      finishDrag();
      return;
    }
    trackPointer(drag, pointerAt(e));
    onResize(drag.lastSize);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    trackPointer(drag, pointerAt(e));
    finishDrag();
  };

  return (
    <div
      role="separator"
      // A handle between columns is a vertical separator, one between rows a horizontal one
      aria-orientation={axis === "x" ? "vertical" : "horizontal"}
      aria-label={label}
      title="Drag to resize, double-click to reset"
      className={cn(
        "z-10 touch-none",
        axis === "x" ? "cursor-ew-resize" : "cursor-ns-resize",
        className,
      )}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      // Cancel coordinates are unreliable (often 0) — keep the last tracked size instead
      onPointerCancel={finishDrag}
      onLostPointerCapture={finishDrag}
      onDoubleClick={onReset}
    />
  );
}
