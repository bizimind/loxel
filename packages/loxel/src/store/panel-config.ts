import type { LucideIcon } from "lucide-react";
import {
  ArrowLeftRightIcon,
  DatabaseIcon,
  FileDiffIcon,
  FileTextIcon,
  FolderTreeIcon,
  GitBranchIcon,
  GlobeIcon,
  ImageIcon,
  MessageSquareIcon,
  PencilRulerIcon,
  ScrollTextIcon,
  SquareTerminalIcon,
} from "lucide-react";

import type { ActionId } from "./keybindings/action-registry";

export type PanelZone = "left" | "bottom" | "right" | "center";

/** The sidebar panels' IDs; SIDEBAR_PANELS below describes them. */
export type PanelId = "changes" | "projectFiles" | "git" | "comments" | "logs";

export interface SidebarPanelDef {
  id: PanelId;
  label: string;
  icon: LucideIcon;
  /** The zone this panel starts in by default. */
  defaultZone: "left" | "bottom" | "right";
  /**
   * All zones this panel is allowed in. The side panels move between the left and right zones; the
   * bottom zone's panels (the project's, rather than the worktree's) stay in it.
   */
  allowedZones: readonly PanelZone[];
  /** Whether this panel is the default-active panel for its zone on fresh load. */
  defaultActive: boolean;
}

/**
 * Single source of truth for all sidebar panel configuration.
 * Order within each zone determines toolbar icon order and layout creation order.
 *
 * A zone shows one of its panels at a time (ZoneLayout).
 *
 * To add/remove/reconfigure a sidebar panel: edit this array.
 * To change which panels are open by default: toggle `defaultActive`.
 */
export const SIDEBAR_PANELS: readonly SidebarPanelDef[] = [
  {
    id: "projectFiles",
    label: "Project Files",
    icon: FolderTreeIcon,
    defaultZone: "left",
    allowedZones: ["left", "right"],
    defaultActive: false,
  },
  {
    id: "changes",
    label: "Changes",
    icon: FileDiffIcon,
    defaultZone: "left",
    allowedZones: ["left", "right"],
    defaultActive: false,
  },
  {
    id: "git",
    label: "Git",
    icon: GitBranchIcon,
    defaultZone: "bottom",
    allowedZones: ["bottom"],
    defaultActive: false,
  },
  {
    id: "comments",
    label: "Comments",
    icon: MessageSquareIcon,
    // The worktree's, so never on the right, the app-wide side (app panels)
    defaultZone: "left",
    allowedZones: ["left"],
    defaultActive: false,
  },
  {
    id: "logs",
    label: "Logs",
    icon: ScrollTextIcon,
    defaultZone: "bottom",
    allowedZones: ["bottom"],
    defaultActive: false,
  },
];

// ---------------------------------------------------------------------------
// Center panel registry
// ---------------------------------------------------------------------------

export interface CenterPanelDef {
  /** Unique type key for this panel kind. */
  readonly type: string;
  /** ID prefix for multi-instance panels, or exact ID for singletons. */
  readonly idPrefix: string;
  /** Dockview `component` key (maps to `components` registry in panels.tsx). */
  readonly component: string;
  /** Dockview `tabComponent` key (maps to `tabComponents` registry in panels.tsx). */
  readonly tabComponent: string;
  /** Lucide icon used in tabs and quickstart. */
  readonly icon: LucideIcon;
  /** Label shown in the quickstart (`CenterWatermark`). Null = not shown. */
  readonly quickstartLabel: string | null;
  /** ActionId for the "new panel" keybinding. Null if not creatable via keybinding. */
  readonly actionId: ActionId | null;
  /** Custom event name for creation. */
  readonly createEvent: string;
  /** Custom event name for opening an existing file. Null if not applicable. */
  readonly openEvent: string | null;
  /** Default title prefix for nextPanelTitle(). */
  readonly titlePrefix: string;
  /** Panel kind — describes the panel's runtime behavior. */
  readonly kind: "connected-process" | "file-editor" | "state-view";
  /** Whether only one instance of this panel type can exist. */
  readonly singleton: boolean;
  /**
   * Whether the panel needs a worktree (its files or project). Home, the layout shown with no
   * worktree active, holds only panels that don't: browsers, terminals in the home directory, and
   * plans saved as Home drafts.
   */
  readonly needsWorktree: boolean;
}

/**
 * Single source of truth for all center panel configuration.
 *
 * To add a new center panel type: add an entry here, then register its
 * React component in panels.tsx `components` and its tab in `tabComponents`.
 * Everything else (quickstart, keybinding dispatch, split logic)
 * is derived automatically from this registry.
 */
export const CENTER_PANELS = [
  // Order determines quickstart menu order (entries with quickstartLabel), so the Database entry
  // stays last.
  {
    type: "terminal",
    idPrefix: "terminal-",
    component: "terminal",
    tabComponent: "terminalTab",
    icon: SquareTerminalIcon,
    quickstartLabel: "New Terminal",
    actionId: "panel.new.terminal" as const,
    createEvent: "loxel-create-terminal",
    openEvent: null,
    titlePrefix: "Terminal",
    kind: "connected-process" as const,
    singleton: false,
    needsWorktree: false,
  },
  {
    type: "browser",
    idPrefix: "browser-",
    component: "browser",
    tabComponent: "browserTab",
    icon: GlobeIcon,
    quickstartLabel: "New Browser",
    actionId: "panel.new.browser" as const,
    createEvent: "loxel-create-browser",
    openEvent: null,
    titlePrefix: "Browser",
    kind: "state-view" as const,
    singleton: false,
    needsWorktree: false,
  },
  {
    type: "editor",
    idPrefix: "editor-",
    component: "editor",
    tabComponent: "markdownEditorTab",
    icon: FileTextIcon,
    quickstartLabel: "New Plan",
    actionId: "panel.new.markdown" as const,
    createEvent: "loxel-create-editor",
    openEvent: "loxel-open-markdown-editor",
    titlePrefix: "Note",
    kind: "file-editor" as const,
    singleton: false,
    needsWorktree: false,
  },
  {
    type: "excalidraw",
    idPrefix: "drawing-",
    component: "excalidraw",
    tabComponent: "excalidrawEditorTab",
    icon: PencilRulerIcon,
    quickstartLabel: "New Drawing",
    actionId: "panel.new.drawing" as const,
    createEvent: "loxel-create-drawing",
    openEvent: "loxel-open-drawing-editor",
    titlePrefix: "Drawing",
    kind: "file-editor" as const,
    singleton: false,
    needsWorktree: true,
  },
  // Panels without a quickstart entry, then Database, the quickstart's last entry
  {
    type: "media",
    idPrefix: "media-",
    component: "media",
    tabComponent: "mediaTab",
    icon: ImageIcon,
    quickstartLabel: null,
    actionId: null,
    createEvent: "loxel-create-media",
    openEvent: "loxel-open-media-viewer",
    titlePrefix: "Media",
    kind: "state-view" as const,
    singleton: false,
    needsWorktree: true,
  },
  {
    type: "codeEditor",
    idPrefix: "codeeditor-",
    component: "codeEditor",
    tabComponent: "codeEditorTab",
    icon: FileTextIcon,
    quickstartLabel: null,
    actionId: null,
    createEvent: "loxel-create-code-editor",
    openEvent: "loxel-open-code-editor",
    titlePrefix: "Untitled",
    kind: "file-editor" as const,
    singleton: false,
    needsWorktree: true,
  },
  {
    type: "diff",
    idPrefix: "diff",
    component: "diff",
    tabComponent: "diffTab",
    icon: FileDiffIcon,
    quickstartLabel: null,
    actionId: null,
    createEvent: "loxel-open-diff",
    openEvent: "loxel-open-diff",
    titlePrefix: "Diff",
    kind: "state-view" as const,
    singleton: true,
    needsWorktree: true,
  },
  {
    type: "patchDiff",
    idPrefix: "patchdiff-",
    component: "patchDiff",
    tabComponent: "patchDiffTab",
    icon: FileDiffIcon,
    quickstartLabel: null,
    actionId: null,
    createEvent: "loxel-open-patch-diff",
    openEvent: "loxel-open-patch-diff",
    titlePrefix: "Patch",
    kind: "state-view" as const,
    singleton: false,
    needsWorktree: true,
  },
  {
    type: "compare",
    idPrefix: "compare-",
    component: "compare",
    tabComponent: "compareTab",
    icon: ArrowLeftRightIcon,
    quickstartLabel: null,
    actionId: null,
    createEvent: "loxel-compare-files",
    openEvent: null,
    titlePrefix: "Compare",
    kind: "file-editor" as const,
    singleton: false,
    needsWorktree: true,
  },
  {
    type: "localDb",
    idPrefix: "localdb-main",
    component: "localDb",
    tabComponent: "localDbTab",
    icon: DatabaseIcon,
    quickstartLabel: "Database",
    actionId: "panel.open.localdb" as const,
    createEvent: "loxel-open-localdb",
    openEvent: "loxel-open-localdb",
    titlePrefix: "Database",
    kind: "state-view" as const,
    singleton: true,
    needsWorktree: true,
  },
] as const satisfies readonly CenterPanelDef[];

/** Derived type: center panel type key. */
export type CenterPanelType = (typeof CENTER_PANELS)[number]["type"];

// --- Derived lookups from CENTER_PANELS ---

const centerPanelByType = new Map<string, CenterPanelDef>(
  CENTER_PANELS.map((def) => [def.type, def]),
);

/** Look up a center panel def by its type key. */
export function getCenterPanelDefByType(type: string): CenterPanelDef | undefined {
  return centerPanelByType.get(type);
}

/** Look up a center panel def by matching its ID prefix against a panel ID. */
export function getCenterPanelDef(panelId: string): CenterPanelDef | undefined {
  for (const def of CENTER_PANELS) {
    if (def.singleton ? panelId === def.idPrefix : panelId.startsWith(def.idPrefix)) {
      return def;
    }
  }
  return undefined;
}

/** All quickstart-visible panels (for `CenterWatermark`). */
export const QUICKSTART_PANELS = CENTER_PANELS.filter(
  (def): def is typeof def & { quickstartLabel: string } => def.quickstartLabel !== null,
);

/** Whether panels of a center panel type need a worktree, so none can open in Home. */
export function panelTypeNeedsWorktree(type: string): boolean {
  return getCenterPanelDefByType(type)?.needsWorktree ?? true;
}

/** Map from actionId → createEvent for panel creation keybindings. */
const actionToCreateEvent = new Map<string, string>(
  CENTER_PANELS.filter((d) => d.actionId !== null).map((d) => [d.actionId!, d.createEvent]),
);

/** Get the custom event name for a panel creation action ID. */
export function getCreateEventForAction(actionId: string): string | undefined {
  return actionToCreateEvent.get(actionId);
}

// ---------------------------------------------------------------------------
// Sidebar derived lookups
// ---------------------------------------------------------------------------

function panelsInZone(zone: "left" | "bottom" | "right"): SidebarPanelDef[] {
  return SIDEBAR_PANELS.filter((def) => def.defaultZone === zone);
}

const panelDefMap = new Map<PanelId, SidebarPanelDef>(SIDEBAR_PANELS.map((def) => [def.id, def]));

/** Which zones each PanelId is allowed in. */
function buildAllowedZones(): Record<PanelId, readonly PanelZone[]> {
  const zones: Partial<Record<PanelId, readonly PanelZone[]>> = {};
  for (const def of SIDEBAR_PANELS) {
    zones[def.id] = def.allowedZones;
  }
  return zones as Record<PanelId, readonly PanelZone[]>;
}

export const ALLOWED_ZONES: Record<PanelId, readonly PanelZone[]> = buildAllowedZones();

/**
 * The side toolbars' app-wide buttons: the Resource Monitor, the notification center and Settings.
 * They sit among the panels' toggles, and move and reorder like them, between the left and right
 * toolbars. Each opens as a popover or dialog, or, in its panel mode, as an app panel: a column at
 * the window's edge beside its toolbar, shown in every worktree (app-panels.ts).
 */
export type ToolbarAppItemId = "resourceMonitor" | "notifications" | "settings";
/** Where they start: after the right zone's panels, in this order. */
export const TOOLBAR_APP_ITEMS: readonly ToolbarAppItemId[] = [
  "resourceMonitor",
  "notifications",
  "settings",
];

/** A side toolbar's item: a tool panel's toggle, or one of the app-wide buttons. */
export type ToolbarItemId = PanelId | ToolbarAppItemId;

export function isToolbarAppItem(id: string): id is ToolbarAppItemId {
  return (TOOLBAR_APP_ITEMS as readonly string[]).includes(id);
}

/** Whether `id` names a toolbar item: a tool panel or an app-wide button. */
export function isToolbarItem(id: string): id is ToolbarItemId {
  return isToolbarAppItem(id) || isSidebarPanel(id);
}

/** The zones a toolbar item can be in: a panel's allowed zones; the app buttons, either side. */
export function toolbarItemZones(id: ToolbarItemId): readonly PanelZone[] {
  return isToolbarAppItem(id) ? ["left", "right"] : ALLOWED_ZONES[id];
}

/** Default toolbar entries per zone, derived from SIDEBAR_PANELS defaultZone. */
export const DEFAULT_TOOLBAR_ENTRIES: Record<
  "leftEntries" | "bottomEntries" | "rightEntries",
  { panelId: ToolbarItemId }[]
> = {
  leftEntries: panelsInZone("left").map((def) => ({ panelId: def.id })),
  bottomEntries: panelsInZone("bottom").map((def) => ({ panelId: def.id })),
  rightEntries: [
    ...panelsInZone("right").map((def) => ({ panelId: def.id })),
    ...TOOLBAR_APP_ITEMS.map((id) => ({ panelId: id })),
  ],
};

/** Default active panel per zone (first `defaultActive: true` panel, or null). */
export const DEFAULT_ACTIVE_LEFT: PanelId | null =
  panelsInZone("left").find((def) => def.defaultActive)?.id ?? null;

export const DEFAULT_ACTIVE_BOTTOM: PanelId | null =
  panelsInZone("bottom").find((def) => def.defaultActive)?.id ?? null;

export const DEFAULT_ACTIVE_RIGHT: PanelId | null =
  panelsInZone("right").find((def) => def.defaultActive)?.id ?? null;

/** All sidebar zones. Use this instead of inline `["left", "bottom", "right"] as const`. */
export const SIDEBAR_ZONES: readonly ("left" | "bottom" | "right")[] = ["left", "bottom", "right"];

/** Initial size for each zone (width for left/right, height for bottom). */
export const ZONE_INITIAL_SIZES = { left: 250, bottom: 300, right: 320 } as const;
/** The smallest an open zone can be dragged: a side zone's width, the bottom zone's height. */
export const ZONE_MIN_SIZES = { left: 220, bottom: 120, right: 220 } as const;

/** Whether a toolbar item can be moved to another zone (dragged by its icon, or a panel's header). */
export function isMovablePanel(panelId: ToolbarItemId): boolean {
  return toolbarItemZones(panelId).length > 1;
}

/** Whether panels can be moved into a zone: one a movable panel is allowed in (not the bottom). */
export function isDropZone(zone: PanelZone): boolean {
  return SIDEBAR_PANELS.some((def) => isMovablePanel(def.id) && def.allowedZones.includes(zone));
}

/** Whether `id` names a tool panel (one of SIDEBAR_PANELS). */
export function isSidebarPanel(id: string): id is PanelId {
  return panelDefMap.has(id as PanelId);
}

/** A sidebar panel's definition. */
export function getSidebarPanelDef(panelId: PanelId): SidebarPanelDef {
  const def = panelDefMap.get(panelId);
  if (!def) throw new Error(`Unknown sidebar panel: ${panelId}`);
  return def;
}

/** Icon for a sidebar panel. */
export function getPanelIcon(panelId: PanelId): LucideIcon | undefined {
  return panelDefMap.get(panelId)?.icon;
}

/** Label for a sidebar panel. */
export function getPanelLabel(panelId: PanelId): string | undefined {
  return panelDefMap.get(panelId)?.label;
}
