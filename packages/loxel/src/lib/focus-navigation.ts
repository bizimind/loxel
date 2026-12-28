/**
 * Spatial keyboard focus navigation (`panel.focus.*`, ⌃⇧+arrow by default) across the window's
 * areas, left to right:
 *
 *   worktree sidebar ⇄ left tool bar ⇄ center panels ⇄ right tool bar
 *
 * - Center: arrows move between groups (tabs within a group are ⌘⇧[ ] / ⌃Tab). Leaving the
 *   center's left or right edge enters the tool bar on that side; leaving its bottom edge enters
 *   the bottom zone's panel when that zone is expanded.
 * - Tool bars: up/down walks the icons (the left bar lists the left zone, then the bottom zone).
 *   Landing on an icon of an expanded zone shows that panel and focuses its content; landing on
 *   an icon of a collapsed zone focuses only the icon, which Enter/Space expands. Up from inside
 *   the bottom panel's content returns to the center.
 * - Worktree sidebar: up/down moves a cursor over the visible entries; Enter switches. Hidden
 *   worktrees are not rendered in the collapsed rail, so they are skipped there.
 *
 * The current area is derived from DOM focus, so mouse clicks and keyboard navigation agree. Where
 * focus is on nothing marked (the page itself, a menu or popover portalled to the page's end), the
 * last marked area it was in counts (`trackFocusAreas`). Moves only ever focus elements, shown as
 * focused (`focusVisibly`), and panels take focus through `requestPanelFocus`; the tool bars'
 * items are the icons rendered, so an area with nothing rendered is skipped.
 */

import type { IDockviewPanel } from "dockview-react";

import { formatWorktreeRef } from "@/api/worktree-ref";
import { findAdjacentCenterGroup } from "@/store/layout-actions";
import type { MoveDirection } from "@/store/layout-actions";
import { type PanelId, isSidebarPanel } from "@/store/panel-config";
import { useProjectStore } from "@/store/projects";
import type { SidebarZone } from "@/store/settings-store";
import {
  getActiveSidebarPanel,
  getCenterApi,
  getSidebarPanelElement,
  getSidebarPanelZone,
  togglePanel,
  ZONE_PANEL_ATTR,
} from "@/store/tools-bar";
import { useWorktreeStore } from "@/store/worktrees";

import { focusVisibly } from "./dom-focus";
import { FOCUS_AREA_ATTR, SIDEBAR_ENTRY_ATTR, TOOLBAR_PANEL_ATTR } from "./focus-targets";
import { frontendLog } from "./frontend-logger";
import { requestPanelFocus } from "./panel-focus";

const log = frontendLog.child("ui");

type BarSide = "left" | "right";
type CenterEdge = BarSide | "bottom";

type FocusArea =
  | { kind: "worktrees" }
  /** A tool bar icon (`inContent: false`) or the content of its side panel (`inContent: true`). */
  | { kind: "bar"; side: BarSide; panelId: PanelId | null; inContent: boolean }
  | { kind: "center" };

interface BarItem {
  panelId: PanelId;
  zone: SidebarZone;
}

// ---------------------------------------------------------------------------
// Area detection
// ---------------------------------------------------------------------------

/** Run after React commits and dockview lays out the change that preceded this call. */
function afterLayout(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

/** The area an element is in, or null for one in none (the page itself, a portalled menu). */
function areaOf(element: Element): FocusArea | null {
  const zonePanel = element.closest(`[${ZONE_PANEL_ATTR}]`)?.getAttribute(ZONE_PANEL_ATTR);
  if (zonePanel && isSidebarPanel(zonePanel)) {
    const zone = getSidebarPanelZone(zonePanel);
    const side: BarSide = zone === "right" ? "right" : "left";
    return { kind: "bar", side, panelId: zonePanel, inContent: true };
  }
  const area = element.closest(`[${FOCUS_AREA_ATTR}]`)?.getAttribute(FOCUS_AREA_ATTR);
  if (area === "worktrees") return { kind: "worktrees" };
  if (area === "center") return { kind: "center" };
  if (area === "left-bar" || area === "right-bar") {
    const panelId = element.closest(`[${TOOLBAR_PANEL_ATTR}]`)?.getAttribute(TOOLBAR_PANEL_ATTR);
    return {
      kind: "bar",
      side: area === "left-bar" ? "left" : "right",
      panelId: panelId && isSidebarPanel(panelId) ? panelId : null,
      inContent: false,
    };
  }
  return null;
}

/** The last area focus was in, for focus on an element in none. */
let lastArea: FocusArea = { kind: "center" };

/**
 * Track the area focus moves into, and the area a press lands in: pressing on nothing focusable
 * (the chrome, an empty tab row) leaves focus on the page, and the user is where they pressed.
 * Install once for the window; returns the uninstaller.
 */
export function trackFocusAreas(): () => void {
  const onEnter = (e: Event) => {
    const area = e.target instanceof Element ? areaOf(e.target) : null;
    if (area) lastArea = area;
  };
  document.addEventListener("focusin", onEnter, true);
  document.addEventListener("pointerdown", onEnter, true);
  return () => {
    document.removeEventListener("focusin", onEnter, true);
    document.removeEventListener("pointerdown", onEnter, true);
  };
}

function currentArea(): FocusArea {
  const active = document.activeElement;
  return (active && areaOf(active)) ?? lastArea;
}

/**
 * Whether the user is in the center panels: focus is in one, or on the page after a press in the
 * center. Context check for keys that act on a center panel, so they don't reach one from a side
 * panel or the worktree sidebar.
 */
export function isInCenterArea(): boolean {
  return currentArea().kind === "center";
}

// ---------------------------------------------------------------------------
// Center
// ---------------------------------------------------------------------------

function focusCenterPanel(panel: IDockviewPanel): void {
  panel.api.setActive();
  // Activating another panel asks for focus by itself (CenterHost); the already active one doesn't.
  requestPanelFocus(panel.id, panel.view.content.element, { visible: true });
}

/** Move to the adjacent center group. Returns false at the layout's edge in that direction. */
function moveInCenter(direction: MoveDirection): boolean {
  const api = getCenterApi();
  const active = api?.activePanel;
  if (!api || !active) return false;

  const adjacent = findAdjacentCenterGroup(api, active.group, direction);
  const target = adjacent?.activePanel ?? adjacent?.panels[0];
  if (!target) return false;
  focusCenterPanel(target);
  return true;
}

/**
 * Enter the center from its left, right or bottom side: the active group if it touches that edge,
 * otherwise the first group along it (topmost, or leftmost along the bottom). Focuses that
 * group's active tab.
 */
function enterCenter(from: CenterEdge): boolean {
  const api = getCenterApi();
  if (!api) return false;
  // A maximized group is the only one on screen.
  const groups = api.groups.filter(
    (g) => g.panels.length > 0 && (!api.hasMaximizedGroup() || g.api.isMaximized()),
  );
  if (groups.length === 0) return false;

  const rects = new Map(groups.map((g) => [g, g.element.getBoundingClientRect()]));
  const edgeOf = (rect: DOMRect) =>
    from === "left" ? rect.left : from === "right" ? rect.right : rect.bottom;
  const edges = groups.map((g) => edgeOf(rects.get(g)!));
  const edge = from === "left" ? Math.min(...edges) : Math.max(...edges);
  const atEdge = groups.filter((g) => Math.abs(edgeOf(rects.get(g)!) - edge) <= 1);
  const along = (rect: DOMRect) => (from === "bottom" ? rect.left : rect.top);
  const group =
    atEdge.find((g) => g === api.activeGroup) ??
    atEdge.toSorted((a, b) => along(rects.get(a)!) - along(rects.get(b)!))[0];
  const panel = group?.activePanel ?? group?.panels[0];
  if (!panel) return false;
  focusCenterPanel(panel);
  return true;
}

/** Return keyboard focus to the center's active panel (e.g. Escape from a tool bar or a tab rename). */
export function focusActiveCenterPanel(): void {
  const api = getCenterApi();
  const panel = api?.activePanel;
  if (panel) focusCenterPanel(panel);
}

// ---------------------------------------------------------------------------
// Tool bars
// ---------------------------------------------------------------------------

/** A tool bar's items: its rendered icons, in order (none for a bar that isn't rendered). */
function barItems(side: BarSide): BarItem[] {
  const bar = document.querySelector(`[${FOCUS_AREA_ATTR}="${side}-bar"]`);
  if (!bar) return [];
  return Array.from(bar.querySelectorAll(`[${TOOLBAR_PANEL_ATTR}]`)).flatMap((icon) => {
    const panelId = icon.getAttribute(TOOLBAR_PANEL_ATTR);
    const zone = panelId && isSidebarPanel(panelId) ? getSidebarPanelZone(panelId) : null;
    return panelId && zone ? [{ panelId: panelId as PanelId, zone }] : [];
  });
}

/** Focus a tool bar icon. Returns whether it took focus. */
function focusToolbarIcon(panelId: PanelId): boolean {
  const icon = document.querySelector<HTMLElement>(
    `[${TOOLBAR_PANEL_ATTR}="${CSS.escape(panelId)}"]`,
  );
  return !!icon && focusVisibly(icon);
}

/** Focus a sidebar panel's content once its zone shows it (`visible`: shown as focused). */
function focusSidebarPanel(panelId: PanelId, visible = true): void {
  afterLayout(() => {
    const content = getSidebarPanelElement(panelId);
    if (content) requestPanelFocus(panelId, content, { visible });
  });
}

/**
 * Land on a tool bar item, keeping its zone's expanded/collapsed state: in an expanded zone show
 * the panel and focus its content, in a collapsed zone focus only the icon.
 */
function focusBarItem({ panelId, zone }: BarItem): boolean {
  const visible = getActiveSidebarPanel(zone);
  if (visible === null) return focusToolbarIcon(panelId);
  if (visible !== panelId) togglePanel(panelId);
  focusSidebarPanel(panelId);
  return true;
}

/** Enter a tool bar: its zone's visible panel if one is open, otherwise its topmost icon. */
function enterBar(side: BarSide): boolean {
  const items = barItems(side);
  const zones: SidebarZone[] = side === "left" ? ["left", "bottom"] : ["right"];
  const open = zones.map(getActiveSidebarPanel).find((id) => id !== null);
  const item = items.find((i) => i.panelId === open) ?? items[0];
  return !!item && focusBarItem(item);
}

/** Enter the bottom zone's panel from the center, if the zone is expanded. */
function enterBottomPanel(): boolean {
  const visible = getActiveSidebarPanel("bottom");
  if (visible === null) return false;
  focusSidebarPanel(visible);
  return true;
}

/** Step to the next or previous item of a bar; past either end it goes round to the other. */
function moveInBar(side: BarSide, from: PanelId | null, step: 1 | -1): void {
  const items = barItems(side);
  const index = items.findIndex((i) => i.panelId === from);
  const next = index === -1 ? (step === 1 ? 0 : items.length - 1) : index + step;
  const target = items[(next + items.length) % items.length];
  if (target) focusBarItem(target);
}

/**
 * Toggle a sidebar panel and move keyboard focus with it: into the panel when it opens, back to
 * the center when it closes while holding focus. `fromPointer`: toggled by a click, so the focus it
 * moves isn't shown as keyboard focus.
 */
export function toggleSidebarPanel(panelId: PanelId, { fromPointer = false } = {}): void {
  const hadFocus = getSidebarPanelElement(panelId)?.contains(document.activeElement) ?? false;
  togglePanel(panelId);
  const zone = getSidebarPanelZone(panelId);
  if (zone && getActiveSidebarPanel(zone) === panelId) focusSidebarPanel(panelId, !fromPointer);
  else if (hadFocus) focusActiveCenterPanel();
}

// ---------------------------------------------------------------------------
// Worktree sidebar
// ---------------------------------------------------------------------------

function sidebarEntries(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(`[${SIDEBAR_ENTRY_ATTR}]`));
}

function focusSidebarEntry(entry: HTMLElement): void {
  focusVisibly(entry);
  entry.scrollIntoView({ block: "nearest" });
}

/** Move the worktree sidebar cursor to the entry with `id` (see `sidebarEntryProps`), if it is shown. */
export function focusSidebarEntryById(id: string): void {
  const entry = sidebarEntries().find((e) => e.getAttribute(SIDEBAR_ENTRY_ATTR) === id);
  if (entry) focusSidebarEntry(entry);
}

/**
 * Focus the worktree sidebar entry with `id` if it is shown, else the active worktree's entry,
 * else the first entry.
 */
function focusWorktreeEntry(id: string | null): boolean {
  const entries = sidebarEntries();
  const active = useWorktreeStore.getState().activeWorktree;
  const byId = (candidate: string | null) =>
    entries.find((e) => e.getAttribute(SIDEBAR_ENTRY_ATTR) === candidate);
  const entry = byId(id) ?? (active && byId(formatWorktreeRef(active))) ?? entries[0];
  if (!entry) return false;
  focusSidebarEntry(entry);
  return true;
}

/**
 * Collapse or expand the worktree sidebar. When it holds focus, the cursor stays on the same
 * entry — or the active worktree's, if the collapsed rail hides it.
 */
export function toggleWorktreeSidebar(): void {
  const entryId = document.activeElement
    ?.closest(`[${SIDEBAR_ENTRY_ATTR}]`)
    ?.getAttribute(SIDEBAR_ENTRY_ATTR);
  const hadFocus = currentArea().kind === "worktrees";
  useProjectStore.getState().toggleSidebar();
  if (hadFocus) afterLayout(() => focusWorktreeEntry(entryId ?? null));
}

/** Enter the worktree sidebar on the active worktree's entry. */
function enterWorktrees(): boolean {
  return focusWorktreeEntry(null);
}

/** Move the worktree sidebar cursor one entry up or down. */
export function moveWorktreeCursor(step: 1 | -1): void {
  const entries = sidebarEntries();
  const current = document.activeElement?.closest(`[${SIDEBAR_ENTRY_ATTR}]`);
  const index = entries.findIndex((e) => e === current);
  const target = entries[index === -1 ? 0 : index + step];
  if (target) focusSidebarEntry(target);
}

/**
 * Keyboard handling for the worktree sidebar's entries (attach to a container): ↑/↓ move the
 * cursor like ⌃⇧↑/↓, Enter/Space activate the entry (switch worktree), Escape returns focus to
 * the center.
 */
export function handleSidebarEntryKeyDown(e: React.KeyboardEvent): void {
  const entry = e.target;
  if (!(entry instanceof HTMLElement) || !entry.hasAttribute(SIDEBAR_ENTRY_ATTR)) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
  switch (e.key) {
    case "ArrowUp":
    case "ArrowDown":
      e.preventDefault();
      moveWorktreeCursor(e.key === "ArrowUp" ? -1 : 1);
      break;
    case "Enter":
    case " ":
      e.preventDefault();
      entry.click();
      break;
    case "Escape":
      e.preventDefault();
      focusActiveCenterPanel();
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** The window's focus areas, left to right. */
const AREA_ORDER = ["worktrees", "left-bar", "center", "right-bar"] as const;
type AreaStop = (typeof AREA_ORDER)[number];

function areaStop(area: FocusArea): AreaStop {
  if (area.kind === "bar") return area.side === "left" ? "left-bar" : "right-bar";
  return area.kind;
}

/** Enter an area from its `from` side. Returns false when the area has nothing to focus. */
function enterArea(stop: AreaStop, from: BarSide): boolean {
  switch (stop) {
    case "worktrees":
      return enterWorktrees();
    case "left-bar":
      return enterBar("left");
    case "center":
      return enterCenter(from);
    case "right-bar":
      return enterBar("right");
    default: {
      const _exhaustive: never = stop;
      throw new Error(`Unknown focus area: ${String(_exhaustive)}`);
    }
  }
}

/** An area for the log. */
function describeArea(area: FocusArea): string {
  return area.kind === "bar"
    ? `${area.side} ${area.inContent ? "panel" : "bar"}${area.panelId ? ` ${area.panelId}` : ""}`
    : area.kind;
}

function describeElement(element: Element | null): string {
  if (!element) return "nothing";
  if (element === document.body) return "the page";
  return element.tagName.toLowerCase();
}

/** Move keyboard focus one step in `direction` (see module doc for the traversal order). */
export function moveFocus(direction: MoveDirection): void {
  const active = document.activeElement;
  const area = currentArea();
  // Where focus is taken to be, and on what when that is the last area rather than DOM focus's.
  const from =
    active && areaOf(active)
      ? describeArea(area)
      : `${describeArea(area)} (last area; focus on ${describeElement(active)})`;
  moveFocusFrom(area, direction);
  // Logged once the move settles (a panel takes focus after React lays it out), so a surprising
  // move can be traced to where it started.
  afterLayout(() => {
    const now = document.activeElement;
    const to = now ? areaOf(now) : null;
    log.debug("Focus move", { direction, from, to: to ? describeArea(to) : describeElement(now) });
  });
}

function moveFocusFrom(area: FocusArea, direction: MoveDirection): void {
  if (direction === "up" || direction === "down") {
    const step = direction === "down" ? 1 : -1;
    if (area.kind === "center") {
      if (!moveInCenter(direction) && direction === "down") enterBottomPanel();
    } else if (area.kind === "worktrees") {
      moveWorktreeCursor(step);
    } else {
      // Up from inside the bottom panel returns to the center; on its icon it walks the bar.
      const inBottomPanel =
        area.inContent && area.panelId !== null && getSidebarPanelZone(area.panelId) === "bottom";
      if (!(direction === "up" && inBottomPanel && enterCenter("bottom"))) {
        moveInBar(area.side, area.panelId, step);
      }
    }
    return;
  }

  if (area.kind === "center" && moveInCenter(direction)) return;

  // Leave the area: enter the next one in that direction that has something to focus.
  const step = direction === "right" ? 1 : -1;
  const from: BarSide = direction === "right" ? "left" : "right";
  for (
    let i = AREA_ORDER.indexOf(areaStop(area)) + step;
    i >= 0 && i < AREA_ORDER.length;
    i += step
  ) {
    if (enterArea(AREA_ORDER[i]!, from)) return;
  }
}

/**
 * Collapse or expand the area holding focus (`sidebar.toggleFocused`): the worktree sidebar, or
 * the side zone of the focused panel / tool bar icon. Focus stays put — on the same sidebar entry
 * (the active worktree's if the collapsed rail hides it), on the icon of a collapsed zone, or in
 * the content of an expanded one. The center has nothing to collapse.
 */
export function toggleFocusedArea(): void {
  const area = currentArea();
  if (area.kind === "worktrees") {
    toggleWorktreeSidebar();
    return;
  }
  if (area.kind !== "bar" || !area.panelId) return;

  const zone = getSidebarPanelZone(area.panelId);
  if (!zone) return;
  const visible = getActiveSidebarPanel(zone);
  if (visible === null) {
    togglePanel(area.panelId);
    focusSidebarPanel(area.panelId);
    return;
  }
  togglePanel(visible);
  focusToolbarIcon(area.panelId);
}
