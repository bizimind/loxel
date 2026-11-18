/**
 * The side toolbars' items move by drag and drop, between the left and right toolbars and within
 * one, in a phone's rearranging style: while an item is dragged, the toolbars that take it are
 * outlined and their items wiggle, the dragged item leaves its place, and a placeholder opens where
 * it would land, following the pointer (index.css). Its slot is the item's wrapper
 * (`toolbarSlotProps`); the bottom zone's items don't move.
 */
import { createContext, useCallback, useContext } from "react";

import { type ToolbarItemId, isDropZone, isToolbarItem } from "@/store/panel-config";
import type { SidebarZone } from "@/store/settings-store";
import { movePanelToZone } from "@/store/tools-bar";

const ToolbarZoneContext = createContext<SidebarZone | null>(null);

/** Read the zone from the nearest ToolbarZone ancestor. */
export function useToolbarZone(): SidebarZone {
  const zone = useContext(ToolbarZoneContext);
  if (!zone) throw new Error("useToolbarZone must be used inside a <ToolbarZone>");
  return zone;
}

/** The drag data type of a dragged toolbar item; the value is its id. */
const PANEL_DRAG_TYPE = "application/x-loxel-panel";

/** On the root while a toolbar item (its icon, or a side panel's header) is dragged. */
const PANEL_DRAGGING_ATTR = "data-panel-dragging";
/** On a toolbar item's slot (its wrapper); the value is the item's id. */
const SLOT_ATTR = "data-toolbar-slot";
/** On the dragged item's slot, which leaves its place while it is dragged. */
const SOURCE_ATTR = "data-drag-source";
/** On a toolbar zone while a dragged item is over it. */
const DRAG_OVER_ATTR = "data-drag-over";
/** On the slot a dragged item would be dropped before. */
const DROP_BEFORE_ATTR = "data-drop-before";
/** On a toolbar zone a dragged item would be dropped at the end of. */
const DROP_END_ATTR = "data-drop-end";

/** Props for a toolbar item's slot: the wrapper that holds its place in the toolbar. */
export function toolbarSlotProps(id: ToolbarItemId) {
  return { [SLOT_ATTR]: id };
}

/** Clear the drop marks of a drag over toolbars. */
function clearDropMarks(): void {
  const marks = [DRAG_OVER_ATTR, DROP_BEFORE_ATTR, DROP_END_ATTR];
  for (const el of document.querySelectorAll(marks.map((m) => `[${m}]`).join(","))) {
    for (const mark of marks) el.removeAttribute(mark);
  }
}

/**
 * A squircle tile with the item's icon, as the drag image: the slot itself, snapshotted as it is,
 * would be a faint square. The icon is the item's toolbar icon (a panel dragged by its header too).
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
 * Starts dragging a toolbar item (its icon, or a side panel's header): the zones and the toolbars
 * take it as a move to them. The root is flagged for the drag's length so the drop targets show
 * themselves (hover does not update during a drag), and the item's slot leaves its place once the
 * drag is under way (hiding it in dragstart would cancel the drag).
 */
export function startPanelDrag(
  e: React.DragEvent,
  id: ToolbarItemId,
  source: HTMLElement | null,
): void {
  e.dataTransfer.setData(PANEL_DRAG_TYPE, id);
  e.dataTransfer.effectAllowed = "move";
  const tile = dragTile(id, source);
  e.dataTransfer.setDragImage(tile, tile.offsetWidth / 2, tile.offsetHeight / 2);
  setTimeout(() => tile.remove(), 0);

  const root = document.documentElement;
  root.setAttribute(PANEL_DRAGGING_ATTR, "");
  const slot = document.querySelector(`[${SLOT_ATTR}="${CSS.escape(id)}"]`);
  const hideSource = setTimeout(() => slot?.setAttribute(SOURCE_ATTR, ""), 0);
  // Over anything but a toolbar taking the item, no toolbar is marked as the drop target.
  // (dragleave can't tell: Chromium fires it between a toolbar's own elements too.)
  const offToolbars = (ev: DragEvent) => {
    if (!(ev.target instanceof Element && ev.target.closest("[data-drop-zone]"))) clearDropMarks();
  };
  const end = () => {
    clearTimeout(hideSource);
    root.removeAttribute(PANEL_DRAGGING_ATTR);
    slot?.removeAttribute(SOURCE_ATTR);
    clearDropMarks();
    window.removeEventListener("dragover", offToolbars);
    window.removeEventListener("dragend", end, true);
    window.removeEventListener("drop", end, true);
  };
  window.addEventListener("dragover", offToolbars);
  window.addEventListener("dragend", end, true);
  window.addEventListener("drop", end, true);
}

/** Whether a drag carries a toolbar item. Its id can only be read on drop. */
export function isPanelDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes(PANEL_DRAG_TYPE);
}

/** The toolbar item a drop carries, or null for any other drop. */
export function droppedPanel(e: React.DragEvent): ToolbarItemId | null {
  const id = e.dataTransfer.getData(PANEL_DRAG_TYPE);
  return isToolbarItem(id) ? id : null;
}

/**
 * Where in `zone` a drop at `y` lands: before the first of its slots (other than the dragged one)
 * whose middle is below the pointer, or at the end. Measured on the slots themselves, which the
 * placeholder's room (a margin above a slot) doesn't move, so it doesn't jump back and forth.
 */
function dropSlotAt(zone: Element, y: number): Element | null {
  for (const slot of zone.querySelectorAll(`[${SLOT_ATTR}]:not([${SOURCE_ATTR}])`)) {
    const rect = slot.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return slot;
  }
  return null;
}

/**
 * Provides zone context to child ToolsBarIcon components and, for a zone items can be moved into
 * (not the bottom one), handles drops: a toolbar item or a panel's header dropped here moves to
 * this zone, where the placeholder showed it. `data-drop-zone` marks it for the drag styles.
 */
export function ToolbarZone({
  zone,
  className,
  children,
  ...rest
}: { zone: SidebarZone; className?: string; children: React.ReactNode } & Omit<
  React.HTMLAttributes<HTMLDivElement>,
  "className" | "children" | "onDrop" | "onDragOver"
>) {
  const acceptsDrops = isDropZone(zone);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      const id = droppedPanel(e);
      if (!id) return;
      e.preventDefault();
      const before = dropSlotAt(e.currentTarget, e.clientY)?.getAttribute(SLOT_ATTR);
      clearDropMarks();
      movePanelToZone(id, zone, before && isToolbarItem(before) ? before : null);
    },
    [zone],
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (!isPanelDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    // Mark this zone, and where the item would land, for the placeholder (index.css).
    const before = dropSlotAt(e.currentTarget, e.clientY);
    const zoneEl = e.currentTarget;
    const marked = before
      ? before.hasAttribute(DROP_BEFORE_ATTR)
      : zoneEl.hasAttribute(DROP_END_ATTR);
    if (zoneEl.hasAttribute(DRAG_OVER_ATTR) && marked) return;
    clearDropMarks();
    zoneEl.setAttribute(DRAG_OVER_ATTR, "");
    if (before) before.setAttribute(DROP_BEFORE_ATTR, "");
    else zoneEl.setAttribute(DROP_END_ATTR, "");
  }, []);

  return (
    <ToolbarZoneContext value={zone}>
      <div
        {...rest}
        className={className}
        data-drop-zone={acceptsDrops || undefined}
        onDrop={acceptsDrops ? handleDrop : undefined}
        onDragOver={acceptsDrops ? handleDragOver : undefined}
      >
        {children}
      </div>
    </ToolbarZoneContext>
  );
}

/**
 * The end of a toolbar's items: room for the placeholder when a dragged item would land last, or
 * a slot to drop one in when the toolbar holds none.
 */
export function ToolbarDropSlot() {
  return <span className="toolbar-drop-slot" aria-hidden />;
}

/**
 * A toolbar's active backgrounds: a pill drawn behind the toggle of its zone's open panel, and one
 * behind the button of the app panel the column beside it shows, each anchored to its button with
 * CSS anchor positioning, so it slides to the newly pressed one when the open panel changes
 * (index.css). Goes first in the element holding the toolbar's buttons.
 */
export function ToolbarActivePill() {
  return (
    <>
      <span className="toolbar-active-pill" data-kind="zone" aria-hidden />
      <span className="toolbar-active-pill" data-kind="app" aria-hidden />
    </>
  );
}
