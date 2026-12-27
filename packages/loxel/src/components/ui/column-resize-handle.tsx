import type { MouseEvent as ReactMouseEvent, TouchEvent as ReactTouchEvent } from "react";

import { cn } from "@/lib/utils";

type StartEvent = ReactMouseEvent | ReactTouchEvent;

function clientX(e: StartEvent | MouseEvent | TouchEvent): number {
  return "touches" in e ? (e.touches[0]?.clientX ?? 0) : e.clientX;
}

interface LeftEdgeResize {
  startWidth: number;
  minWidth: number;
  onResize: (width: number) => void;
}

/**
 * Resize a column by dragging its left edge. Dragging right makes it narrower. This is for columns
 * after a flexible one, whose right edges do not move.
 */
export function startLeftEdgeResize(
  e: StartEvent,
  { startWidth, minWidth, onResize }: LeftEdgeResize,
): void {
  e.preventDefault();
  e.stopPropagation();
  const startX = clientX(e);

  const handleMove = (moveEvent: MouseEvent | TouchEvent) => {
    onResize(Math.max(minWidth, startWidth + startX - clientX(moveEvent)));
  };
  const handleUp = () => {
    document.removeEventListener("mousemove", handleMove);
    document.removeEventListener("mouseup", handleUp);
    document.removeEventListener("touchmove", handleMove);
    document.removeEventListener("touchend", handleUp);
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
  };

  document.addEventListener("mousemove", handleMove);
  document.addEventListener("mouseup", handleUp);
  document.addEventListener("touchmove", handleMove);
  document.addEventListener("touchend", handleUp);
  document.body.style.cursor = "col-resize";
  document.body.style.userSelect = "none";
}

interface ColumnResizeHandleProps {
  /** The edge of the column the handle is on. The column must be positioned. */
  edge: "left" | "right";
  onStart: (e: StartEvent) => void;
  onReset?: () => void;
  className?: string;
}

/** The line between two columns that the user drags to resize one. */
export function ColumnResizeHandle({ edge, onStart, onReset, className }: ColumnResizeHandleProps) {
  return (
    <div
      className={cn(
        "hover:bg-primary/30 pointer-events-auto absolute top-0 h-full w-0.5 cursor-col-resize",
        edge === "left" ? "-left-px" : "-right-px",
        className,
      )}
      onMouseDown={onStart}
      onTouchStart={onStart}
      onDoubleClick={onReset}
    />
  );
}
