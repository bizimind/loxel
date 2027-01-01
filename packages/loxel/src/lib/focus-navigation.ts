/**
 * Spatial keyboard focus navigation (`panel.focus.*`, ⌃⇧+arrow by default) across the window's
 * areas, left to right:
 *
 *   worktree sidebar ⇄ side panels' toggles (left zone) ⇄ center panels ⇄ right tool bar
 *                                                   ⇅
 *                                     bottom panels (their toggles in the status bar)
 *
 * - Center: arrows move between groups (tabs within a group are ⌘⇧[ ] / ⌃Tab). Leaving the
 *   center's left or right edge enters the tool bar on that side; leaving its bottom edge enters
 *   the bottom zone: its panel when the zone is expanded, otherwise its toggles.
 * - Side tool bars (the left zone's notch, the right bar): up/down walks the icons. Landing on an
 *   icon of an expanded zone shows that panel and focuses its content; landing on an icon of a
 *   collapsed zone focuses only the icon, which Enter/Space expands.
 * - Bottom zone: its toggles are a row, so left/right walk them (the same way), and past either
 *   end leave for the area on that side, as from the center. Up returns to the center.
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
import { type AppPanelId, opensAsPanel, useAppPanelsStore } from "@/store/app-panels";
import { findAdjacentCenterGroup } from "@/store/layout-actions";
import type { MoveDirection } from "@/store/layout-actions";
import {
  type PanelId,
  type SidebarZone,
  type Toolbar,
  getSidebarPanelDef,
  isSidebarPanel,
  isToolbarAppItem,
  isToolbarItem,
  itemToolbar,
} from "@/store/panel-config";
import { pluginPanelAround } from "@/store/plugin-pages";
import { useProjectStore } from "@/store/projects";
import {
  getActiveSidebarPanel,
  getCenterApi,
  getSidebarPanelElement,
  getToolbarItems,
  isSidebarPanelOpen,
  reorderToolbarItem,
  togglePanel,
  ZONE_PANEL_ATTR,
} from "@/store/tools-bar";
import { useWorktreeStore } from "@/store/worktrees";

import {
  APP_PANEL_ATTR,
  appPanelElement,
  hideAppPanel,
  openAppItem,
  showAppPanel,
} from "./app-panels";
import { focusVisibly } from "./dom-focus";
import {
  FOCUS_AREA_ATTR,
  panelHost,
  SIDEBAR_ENTRY_ATTR,
  TOOLBAR_ITEM_ATTR,
  TOOLBAR_PANEL_ATTR,
} from "./focus-targets";
import { frontendLog } from "./frontend-logger";
import { dropRequestIfLeft, requestPanelFocus } from "./panel-focus";
import { onWebviewFocus } from "./webview-focus";

const log = frontendLog.child("ui");

type BarSide = "left" | "right";
/**
 * A tool bar: the left one (the left zone's toggles), the right one (the app-wide buttons), and the
 * bottom zone's row in the status bar.
 */
type Bar = Toolbar;
type CenterEdge = BarSide | "bottom";

type FocusArea =
  | { kind: "worktrees" }
  /**
   * A tool bar icon (`inContent: false`), or the content of its tool panel or of its app panel in
   * the column beside the right bar (`inContent: true`).
   */
  | {
      kind: "bar";
      side: Bar;
      panelId: PanelId | null;
      appPanel?: AppPanelId | null;
      inContent: boolean;
      item?: Element | null;
    }
  | { kind: "center" };

/**
 * A tool bar's item: a panel's toggle (with its panel and zone), an app-wide button in its panel
 * mode (with its app panel), or another button of the bar.
 */
interface BarItem {
  element: HTMLElement;
  /** The tool panel it opens in its zone. */
  panelId: PanelId | null;
  zone: SidebarZone | null;
  /** The app panel it opens in the column beside its bar, in its panel mode. */
  appPanel: AppPanelId | null;
}

// ---------------------------------------------------------------------------
// Area detection
// ---------------------------------------------------------------------------

/** Run after React commits and dockview lays out the change that preceded this call. */
function afterLayout(fn: () => void): void {
  requestAnimationFrame(() => requestAnimationFrame(fn));
}

/** The area an element is in, or null for one in none (the page itself, a portalled menu). */
function areaOf(target: Element): FocusArea | null {
  // A plugin's page is laid over its panel, outside it: it is where its panel is.
  const element = pluginPanelAround(target) ?? target;
  const zonePanel = element.closest(`[${ZONE_PANEL_ATTR}]`)?.getAttribute(ZONE_PANEL_ATTR);
  if (zonePanel && isSidebarPanel(zonePanel)) {
    const side = getSidebarPanelDef(zonePanel).zone;
    return { kind: "bar", side, panelId: zonePanel, inContent: true, item: null };
  }
  // An app panel: its button stands for it in the right bar.
  const appPanel = element.closest(`[${APP_PANEL_ATTR}]`)?.getAttribute(APP_PANEL_ATTR);
  if (appPanel && isToolbarAppItem(appPanel)) {
    const item = document.querySelector(`[${TOOLBAR_ITEM_ATTR}="${appPanel}"]`);
    return { kind: "bar", side: "right", panelId: null, appPanel, inContent: true, item };
  }
  const area = element.closest(`[${FOCUS_AREA_ATTR}]`)?.getAttribute(FOCUS_AREA_ATTR);
  if (area === "worktrees") return { kind: "worktrees" };
  if (area === "center") return { kind: "center" };
  if (area === "left-bar" || area === "right-bar" || area === "bottom-bar") {
    const panelId = element.closest(`[${TOOLBAR_PANEL_ATTR}]`)?.getAttribute(TOOLBAR_PANEL_ATTR);
    return {
      kind: "bar",
      side: area === "left-bar" ? "left" : area === "right-bar" ? "right" : "bottom",
      panelId: panelId && isSidebarPanel(panelId) ? panelId : null,
      inContent: false,
      item: element.closest(`[${TOOLBAR_ITEM_ATTR}]`),
    };
  }
  return null;
}

/** The last area focus was in, for focus on an element in none. */
let lastArea: FocusArea = { kind: "center" };

/** On the root while focus is in a browser page's `<webview>` (see `trackFocusAreas`). */
const PAGE_FOCUSED_ATTR = "data-page-focused";

/**
 * Track the area focus moves into, and the area a press lands in: pressing on nothing focusable
 * (the chrome, an empty tab row) leaves focus on the page, and the user is where they pressed.
 * Focus moving into a browser page's `<webview>` fires no focusin, and `:focus-within` stops
 * matching around it (the window's document no longer has focus), so the root is marked
 * (`data-page-focused`) while it is there, for the styles that show where focus is: found when
 * the element focus left is blurred (focus given to the page by the app, or a click into it), or
 * reported (`onWebviewFocus`: a click into the page from another app), and cleared once focus is
 * back in the window's own elements. Install once for the window; returns the uninstaller.
 */
export function trackFocusAreas(): () => void {
  const root = document.documentElement;
  const onEnter = (e: Event) => {
    const area = e.target instanceof Element ? areaOf(e.target) : null;
    if (area) lastArea = area;
  };
  const onFocusIn = (e: FocusEvent) => {
    root.removeAttribute(PAGE_FOCUSED_ATTR);
    onEnter(e);
  };
  const markIfInPage = () => {
    const page = document.activeElement;
    if (page?.tagName !== "WEBVIEW") return;
    root.setAttribute(PAGE_FOCUSED_ATTR, "");
    lastArea = areaOf(page) ?? lastArea;
  };
  // The page has focus once the blur settles, with no focusin to say so.
  let pending: ReturnType<typeof setTimeout> | undefined;
  const onFocusOut = () => {
    clearTimeout(pending);
    pending = setTimeout(markIfInPage, 0);
  };
  const offWebviewFocus = onWebviewFocus(markIfInPage);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("pointerdown", onEnter, true);
  return () => {
    offWebviewFocus();
    clearTimeout(pending);
    root.removeAttribute(PAGE_FOCUSED_ATTR);
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("focusout", onFocusOut, true);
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

/** A zone's toggles: the icons rendered for it, in order (none where its bar isn't rendered). */
function barItems(zone: Bar): BarItem[] {
  const bar = document.querySelector(`[${FOCUS_AREA_ATTR}="${zone}-bar"]`);
  if (!bar) return [];
  return Array.from(bar.querySelectorAll<HTMLElement>(`[${TOOLBAR_ITEM_ATTR}]`)).map((element) => {
    const id = element.getAttribute(TOOLBAR_ITEM_ATTR) ?? "";
    const panelId = isSidebarPanel(id) ? id : null;
    // An app-wide button opens a panel only in its panel mode, and a popover or dialog otherwise
    const appPanel = isToolbarAppItem(id) && opensAsPanel(id) ? id : null;
    return { element, panelId, zone: panelId ? getSidebarPanelDef(panelId).zone : null, appPanel };
  });
}

/** Focus the content of the app panel the column shows. */
function focusAppPanelContent(id: AppPanelId): void {
  afterLayout(() => {
    const content = appPanelElement(id);
    if (content) requestPanelFocus(id, content, { visible: true });
  });
}

/** Focus a sidebar panel's content once its zone shows it (`visible`: shown as focused). */
export function focusSidebarPanel(panelId: PanelId, visible = true): void {
  afterLayout(() => {
    const content = getSidebarPanelElement(panelId);
    if (content) requestPanelFocus(panelId, content, { visible });
  });
}

/**
 * Land on a tool bar item. A panel's toggle keeps its zone's expanded/collapsed state: in an
 * expanded zone show the panel and focus its content, in a collapsed zone focus only the icon.
 * Any other button of the bar (notifications, settings) is focused.
 */
function focusBarItem({ element, panelId, zone, appPanel }: BarItem): boolean {
  // The app panel column, like a zone: open, it shows the panel landed on; closed, only the icon
  if (appPanel) {
    const open = useAppPanelsStore.getState().open;
    if (open === null) return focusVisibly(element);
    if (open === appPanel) focusAppPanelContent(appPanel);
    else showAppPanel(appPanel);
    return true;
  }
  if (!panelId || !zone) return focusVisibly(element);
  const visible = getActiveSidebarPanel(zone);
  if (visible === null) return focusVisibly(element);
  if (visible !== panelId) togglePanel(panelId);
  focusSidebarPanel(panelId);
  return true;
}

/**
 * Enter a bar: the first of its items with an open panel (its zone's, or the app panel the column
 * beside the right bar shows), otherwise its first item.
 */
function enterBar(bar: Bar): boolean {
  const items = barItems(bar);
  const open = bar === "right" ? null : getActiveSidebarPanel(bar);
  const openApp = useAppPanelsStore.getState().open;
  const isOpen = (i: BarItem) =>
    (open !== null && i.panelId === open) || (openApp !== null && i.appPanel === openApp);
  const item = items.find(isOpen) ?? items[0];
  return !!item && focusBarItem(item);
}

/**
 * Step to the next or previous item of a bar, from the item focused (`from.item`) or the panel
 * whose content is (`from.panelId`). Past either end it goes round to the other with `wrap`, and
 * otherwise returns false.
 */
function moveInBar(
  zone: Bar,
  from: { panelId: PanelId | null; item?: Element | null },
  step: 1 | -1,
  { wrap = false } = {},
): boolean {
  const items = barItems(zone);
  const index = items.findIndex((i) =>
    from.item ? i.element === from.item : i.panelId !== null && i.panelId === from.panelId,
  );
  const next = index === -1 ? (step === 1 ? 0 : items.length - 1) : index + step;
  const target = items[wrap ? (next + items.length) % items.length : next];
  if (!target) return false;
  focusBarItem(target);
  return true;
}

/**
 * Toggle a sidebar panel and move keyboard focus with it: into the panel when it opens, back to
 * the center when it closes while holding focus. `fromPointer`: toggled by a click, so the focus it
 * moves isn't shown as keyboard focus.
 */
export function toggleSidebarPanel(panelId: PanelId, { fromPointer = false } = {}): void {
  const focused = document.activeElement;
  const hadFocus =
    !!getSidebarPanelElement(panelId)?.contains(focused) || !!panelHost(panelId)?.contains(focused);
  togglePanel(panelId);
  if (isSidebarPanelOpen(panelId)) focusSidebarPanel(panelId, !fromPointer);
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
  if (area.kind !== "bar") return area.kind;
  // The bottom zone lies under the center, so leaving it sideways is leaving the center.
  return area.side === "left" ? "left-bar" : area.side === "right" ? "right-bar" : "center";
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

// ---------------------------------------------------------------------------
// Moving what has focus (⌃⌘ arrows: `panel.move.group*`)
// ---------------------------------------------------------------------------

/**
 * Moves a worktree of the sidebar: up/down among its siblings, left out to its parent's level
 * (right after its old parent), right into the sibling before it. Each project's tree registers one
 * (WorktreeTree.tsx); it returns false for a sidebar entry that isn't one of its worktrees.
 */
export type WorktreeMover = (entryId: string, direction: MoveDirection) => boolean;

const worktreeMovers = new Set<WorktreeMover>();

/** Register a project's worktree mover. Returns the unregister function. */
export function registerWorktreeMover(mover: WorktreeMover): () => void {
  worktreeMovers.add(mover);
  return () => worktreeMovers.delete(mover);
}

/**
 * Move what holds focus in `direction` (`panel.move.group*`, ⌃⌘ arrows), if it is a worktree in
 * the sidebar or a side toolbar's item (its toggle, or its panel's content): a worktree is
 * reordered or reparented; an item moves up or down in its toolbar (left and right do nothing:
 * items stay in their toolbar). Returns false when focus is in the editor area, whose tabs the
 * action moves instead.
 */
export function moveFocusedItem(direction: MoveDirection): boolean {
  const area = currentArea();
  if (area.kind === "center") return false;
  if (area.kind === "worktrees") {
    const entryId = document.activeElement
      ?.closest(`[${SIDEBAR_ENTRY_ATTR}]`)
      ?.getAttribute(SIDEBAR_ENTRY_ATTR);
    if (entryId) {
      for (const mover of worktreeMovers) if (mover(entryId, direction)) break;
    }
    return true;
  }
  moveToolbarItem(area, direction);
  return true;
}

/**
 * Move a side toolbar's item (the focused toggle, or the panel whose content has focus) up or down
 * in its toolbar: a left zone's panel among the worktree's panels, an app-wide button among the
 * buttons. Focus stays with it: on its toggle in the new place, or in its panel's content.
 */
function moveToolbarItem(
  area: Extract<FocusArea, { kind: "bar" }>,
  direction: MoveDirection,
): void {
  if (direction === "left" || direction === "right") return;
  const raw = area.item?.getAttribute(TOOLBAR_ITEM_ATTR) ?? area.panelId ?? area.appPanel;
  if (!raw || !isToolbarItem(raw)) return;
  const toolbar = itemToolbar(raw);
  if (toolbar === "bottom") return;
  // The left toolbar's panels are a worktree's
  if (toolbar === "left" && !useWorktreeStore.getState().activeWorktree) return;

  const items = getToolbarItems(toolbar);
  const index = items.indexOf(raw);
  const target = direction === "up" ? index - 1 : index + 1;
  if (index === -1 || target < 0 || target >= items.length) return;
  // Up: before the previous item; down: before the one after the next (or at the end).
  const before = direction === "up" ? items[target]! : items[target + 1];
  reorderToolbarItem(raw, before ?? null);

  // The toggle (and a panel's content) render anew in their new place: focus them there again.
  afterLayout(() => {
    if (area.inContent && area.panelId) {
      const content = getSidebarPanelElement(area.panelId);
      if (content) requestPanelFocus(area.panelId, content, { visible: true });
      return;
    }
    if (area.inContent && area.appPanel) {
      focusAppPanelContent(area.appPanel);
      return;
    }
    const item = document.querySelector<HTMLElement>(`[${TOOLBAR_ITEM_ATTR}="${CSS.escape(raw)}"]`);
    if (item) focusVisibly(item);
  });
}

/** An area for the log. */
function describeArea(area: FocusArea): string {
  return area.kind === "bar"
    ? `${area.side} ${area.inContent ? "panel" : "bar"}${area.panelId || area.appPanel ? ` ${area.panelId ?? area.appPanel}` : ""}`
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
  dropRequestIfLeft();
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
      if (!moveInCenter(direction) && direction === "down") enterBar("bottom");
    } else if (area.kind === "worktrees") {
      moveWorktreeCursor(step);
    } else if (area.side === "bottom") {
      if (direction === "up") enterCenter("bottom");
    } else {
      // A side bar's items go round: up from the first is the last
      moveInBar(area.side, area, step, { wrap: true });
    }
    return;
  }

  if (area.kind === "center" && moveInCenter(direction)) return;
  if (area.kind === "bar" && area.side === "bottom") {
    if (moveInBar("bottom", area, direction === "right" ? 1 : -1)) return;
  }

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
  if (area.kind !== "bar") return;

  // A tool panel, or an app-wide button (its button, its app panel, or its popover: focus in the
  // popover counts as the button's area, the last one focus was in).
  const id = area.panelId ?? area.item?.getAttribute(TOOLBAR_ITEM_ATTR) ?? null;
  if (id && isToolbarAppItem(id)) {
    toggleAppItem(id);
    return;
  }
  if (!id || !isSidebarPanel(id)) return;

  const visible = getActiveSidebarPanel(getSidebarPanelDef(id).zone);
  if (visible === null) {
    togglePanel(id);
    focusSidebarPanel(id);
    return;
  }
  togglePanel(visible);
  const icon = document.querySelector<HTMLElement>(`[${TOOLBAR_ITEM_ATTR}="${CSS.escape(id)}"]`);
  if (icon) focusVisibly(icon);
}

/**
 * ⌃⇧Space on an app-wide button or its panel: the app panel column opens or closes, focus going
 * into the panel or back to the button; in popover mode its popover or dialog opens (the bell's
 * popover toggles).
 */
function toggleAppItem(id: AppPanelId): void {
  if (!opensAsPanel(id)) {
    openAppItem(id);
    return;
  }
  if (useAppPanelsStore.getState().open !== id) {
    showAppPanel(id);
    return;
  }
  hideAppPanel();
  const icon = document.querySelector<HTMLElement>(`[${TOOLBAR_ITEM_ATTR}="${CSS.escape(id)}"]`);
  if (icon) focusVisibly(icon);
}
