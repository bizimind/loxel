/**
 * The side toolbars' items reorder by drag and drop within their own toolbar, in a phone's
 * rearranging style: while an item is dragged, its toolbar is outlined and its items wiggle, the
 * dragged item leaves its place, and a placeholder opens where it would land, following the pointer
 * (toolbars.css). The left toolbar (the notch) holds the left zone's panels, the right one the
 * app-wide buttons; neither takes the other's items. An item's slot is its wrapper
 * (`toolbarSlotProps`); the bottom zone's chips don't move.
 */
import { useCallback } from "react";

import {
  type SideToolbar,
  type ToolbarItemId,
  isToolbarItem,
  itemToolbar,
} from "@/store/panel-config";
import { reorderToolbarItem } from "@/store/tools-bar";

/**
 * The drag data type of an item dragged in `toolbar`; the value is its id. One type per toolbar, so
 * a toolbar tells during the drag (when only the types can be read) whether the item is its own.
 */
function dragType(toolbar: SideToolbar): string {
  return `application/x-loxel-toolbar-${toolbar}`;
}

/** On a side toolbar's element; the value is the toolbar. */
const TOOLBAR_ATTR = "data-toolbar";
/** On the toolbar whose item is being dragged, for the length of the drag. */
const REORDERING_ATTR = "data-reordering";
/** On a toolbar item's slot (its wrapper); the value is the item's id. */
const SLOT_ATTR = "data-toolbar-slot";
/** On the dragged item's slot, which leaves its place while it is dragged. */
const SOURCE_ATTR = "data-drag-source";
/** On the toolbar while the dragged item is over it. */
const DRAG_OVER_ATTR = "data-drag-over";
/** On the slot the dragged item would be dropped before. */
const DROP_BEFORE_ATTR = "data-drop-before";
/** On the toolbar when the dragged item would be dropped at its end. */
const DROP_END_ATTR = "data-drop-end";

/** Props for a toolbar item's slot: the wrapper that holds its place in the toolbar. */
export function toolbarSlotProps(id: ToolbarItemId) {
  return { [SLOT_ATTR]: id };
}

/** Clear the drop marks of a drag over a toolbar. */
function clearDropMarks(): void {
  const marks = [DRAG_OVER_ATTR, DROP_BEFORE_ATTR, DROP_END_ATTR];
  for (const el of document.querySelectorAll(marks.map((m) => `[${m}]`).join(","))) {
    for (const mark of marks) el.removeAttribute(mark);
  }
}

/**
 * A squircle tile with the item's icon, as the drag image: the slot itself, snapshotted as it is,
 * would be a faint square.
 */
function dragTile(id: ToolbarItemId, source: HTMLElement | null): HTMLElement {
  const tile = document.createElement("div");
  tile.className = "toolbar-drag-tile";
  const icon =
    document.querySelector(`[${SLOT_ATTR}="${CSS.escape(id)}"] svg`) ??
    source?.querySelector("svg");
  if (icon) tile.append(icon.cloneNode(true));
  document.body.append(tile);
  return tile;
}

/**
 * Starts dragging a side toolbar's item. Its toolbar is flagged for the drag's length so it shows
 * itself as the drop area (hover does not update during a drag), and the item's slot leaves its
 * place once the drag is under way (hiding it in dragstart would cancel the drag).
 */
export function startToolbarItemDrag(
  e: React.DragEvent,
  id: ToolbarItemId,
  source: HTMLElement | null,
): void {
  const toolbar = itemToolbar(id);
  if (toolbar === "bottom") return;
  e.dataTransfer.setData(dragType(toolbar), id);
  e.dataTransfer.effectAllowed = "move";
  const tile = dragTile(id, source);
  e.dataTransfer.setDragImage(tile, tile.offsetWidth / 2, tile.offsetHeight / 2);
  setTimeout(() => tile.remove(), 0);

  const home = document.querySelector(`[${TOOLBAR_ATTR}="${toolbar}"]`);
  home?.setAttribute(REORDERING_ATTR, "");
  const slot = document.querySelector(`[${SLOT_ATTR}="${CSS.escape(id)}"]`);
  const hideSource = setTimeout(() => slot?.setAttribute(SOURCE_ATTR, ""), 0);
  // Over anything but its toolbar, the toolbar is not marked as the drop target.
  // (dragleave can't tell: Chromium fires it between a toolbar's own elements too.)
  const offToolbar = (ev: DragEvent) => {
    if (!(ev.target instanceof Node && home?.contains(ev.target))) clearDropMarks();
  };
  const end = () => {
    clearTimeout(hideSource);
    home?.removeAttribute(REORDERING_ATTR);
    slot?.removeAttribute(SOURCE_ATTR);
    clearDropMarks();
    window.removeEventListener("dragover", offToolbar);
    window.removeEventListener("dragend", end, true);
    window.removeEventListener("drop", end);
  };
  window.addEventListener("dragover", offToolbar);
  window.addEventListener("dragend", end, true);
  // Bubbling, so a toolbar's own drop handler reads where the placeholder showed the item first
  window.addEventListener("drop", end);
}

/**
 * Where in `toolbar` a drop at `y` lands: before the first of its slots (other than the dragged
 * one) whose middle is below the pointer, or at the end. Measured on the slots themselves, which the
 * placeholder's room (a margin above a slot) doesn't move, so it doesn't jump back and forth.
 */
function dropSlotAt(toolbar: Element, y: number): Element | null {
  for (const slot of toolbar.querySelectorAll(`[${SLOT_ATTR}]:not([${SOURCE_ATTR}])`)) {
    const rect = slot.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return slot;
  }
  return null;
}

/**
 * A side toolbar's items' container, taking the drops of its own items: one dropped here moves
 * where the placeholder showed it. A drag of another toolbar's item is not taken, and doesn't mark
 * this one.
 */
export function ToolbarZone({
  toolbar,
  className,
  children,
  ...rest
}: { toolbar: SideToolbar; className?: string; children: React.ReactNode } & Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "className" | "children" | "onDrop" | "onDragOver"
>) {
  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      const id = e.dataTransfer.getData(dragType(toolbar));
      if (!isToolbarItem(id)) return;
      e.preventDefault();
      // Where the placeholder showed it, as marked while dragging over (measuring again here would
      // see the layout without the placeholder)
      const toolbarEl = e.currentTarget;
      const markedSlot = toolbarEl.querySelector(`[${DROP_BEFORE_ATTR}]`);
      const slot =
        markedSlot ??
        (toolbarEl.hasAttribute(DROP_END_ATTR) ? null : dropSlotAt(toolbarEl, e.clientY));
      const before = slot?.getAttribute(SLOT_ATTR);
      clearDropMarks();
      reorderToolbarItem(id, before && isToolbarItem(before) ? before : null);
    },
    [toolbar],
  );

  const handleDragOver = useCallback(
    (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(dragType(toolbar))) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      // Mark the toolbar, and where the item would land, for the placeholder (toolbars.css).
      const before = dropSlotAt(e.currentTarget, e.clientY);
      const toolbarEl = e.currentTarget;
      const marked = before
        ? before.hasAttribute(DROP_BEFORE_ATTR)
        : toolbarEl.hasAttribute(DROP_END_ATTR);
      if (toolbarEl.hasAttribute(DRAG_OVER_ATTR) && marked) return;
      clearDropMarks();
      toolbarEl.setAttribute(DRAG_OVER_ATTR, "");
      if (before) before.setAttribute(DROP_BEFORE_ATTR, "");
      else toolbarEl.setAttribute(DROP_END_ATTR, "");
    },
    [toolbar],
  );

  return (
    <div
      {...rest}
      className={className}
      {...{ [TOOLBAR_ATTR]: toolbar }}
      onDrop={handleDrop}
      onDragOver={handleDragOver}
    >
      {children}
    </div>
  );
}

/** The end of a toolbar's items: room for the placeholder when a dragged item would land last. */
export function ToolbarDropSlot() {
  return <span className="toolbar-drop-slot" aria-hidden />;
}

/**
 * A toolbar's active background: a pill drawn behind the toggle of its zone's open panel (`zone`),
 * or behind the button of the app panel the column shows (`app`), anchored to the button with CSS
 * anchor positioning, so it slides to the newly pressed one when the open panel changes
 * (toolbars.css). Goes first in the element holding the toolbar's buttons.
 */
export function ToolbarActivePill({ kind }: { kind: "zone" | "app" }) {
  return <span className="toolbar-active-pill" data-kind={kind} aria-hidden />;
}
