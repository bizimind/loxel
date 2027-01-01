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
  PuzzleIcon,
  ScrollTextIcon,
  SquareTerminalIcon,
} from "lucide-react";

import type { PanelPlace } from "@/plugins/manifest";
import { type PluginPanelKey, isPluginPanelKey } from "@/plugins/plugin-state";

import type { ActionId } from "./keybindings/action-registry";
import { pluginIcon } from "./plugin-icons";
import { findPluginPanel, pluginPanels, usePluginsStore } from "./plugins";

/** A tool zone: the left one beside the editor area, or the bottom one under it. */
export type SidebarZone = "left" | "bottom";

/** Loxel's own sidebar panels' IDs; SIDEBAR_PANELS below describes them. */
export type OwnPanelId = "changes" | "projectFiles" | "git" | "comments" | "logs";
/** A sidebar panel's ID: one of Loxel's own, or a plugin's. */
export type PanelId = OwnPanelId | PluginPanelKey;

export interface SidebarPanelDef {
  id: PanelId;
  label: string;
  icon: LucideIcon;
  /**
   * The zone this panel is in: the worktree's panels on the left, the project's (Git, Logs) at the
   * bottom. Panels reorder within their zone and never leave it.
   */
  zone: SidebarZone;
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
    zone: "left",
    defaultActive: false,
  },
  { id: "changes", label: "Changes", icon: FileDiffIcon, zone: "left", defaultActive: false },
  { id: "git", label: "Git", icon: GitBranchIcon, zone: "bottom", defaultActive: false },
  {
    id: "comments",
    label: "Comments",
    icon: MessageSquareIcon,
    zone: "left",
    defaultActive: false,
  },
  { id: "logs", label: "Logs", icon: ScrollTextIcon, zone: "bottom", defaultActive: false },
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
  {
    // Every plugin's tabs share this type, so a tab stays when its plugin is turned off or removed.
    type: "plugin",
    idPrefix: "plugin-",
    component: "plugin",
    tabComponent: "pluginTab",
    icon: PuzzleIcon,
    quickstartLabel: null,
    actionId: null,
    // Nothing listens: a plugin's panel has one tab, so a split has no second one to make.
    createEvent: "loxel-create-plugin",
    openEvent: null,
    titlePrefix: "Plugin",
    kind: "state-view" as const,
    singleton: false,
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

/** The panels of a zone, in their default order. */
export function panelsInZone(zone: SidebarZone): PanelId[] {
  return SIDEBAR_PANELS.filter((def) => def.zone === zone).map((def) => def.id);
}

const panelDefMap = new Map<PanelId, SidebarPanelDef>(SIDEBAR_PANELS.map((def) => [def.id, def]));

/**
 * The right toolbar's app-wide buttons: the Resource Monitor, the notification center and Settings.
 * They reorder among themselves, and their order is the app's (app-panels.ts), the same in every
 * worktree. Each opens as a popover or dialog, or, in its panel mode, as an app panel: a column at
 * the window's right edge beside the toolbar.
 */
export type OwnAppItemId = "resourceMonitor" | "notifications" | "settings";
/** An app-wide button: one of Loxel's own, or a plugin's, which always opens as an app panel. */
export type ToolbarAppItemId = OwnAppItemId | PluginPanelKey;
/** The default order of Loxel's own. */
export const TOOLBAR_APP_ITEMS: readonly OwnAppItemId[] = [
  "resourceMonitor",
  "notifications",
  "settings",
];

/** A toolbar's item: a tool panel's toggle, or one of the app-wide buttons. */
export type ToolbarItemId = PanelId | ToolbarAppItemId;

/**
 * The toolbars: the left one (the notch) holds the left zone's toggles, the right one the app-wide
 * buttons, and the bottom one (the status bar's chips) the bottom zone's toggles.
 */
export type Toolbar = "left" | "right" | "bottom";
/** A side toolbar: one whose items reorder. */
export type SideToolbar = Exclude<Toolbar, "bottom">;

/** The place of a plugin's panel, or null for one no plugin has now. */
function pluginPlace(id: string): PanelPlace | null {
  return isPluginPanelKey(id) ? (findPluginPanel(id)?.panel.place ?? null) : null;
}

/** The keys of every plugin's panels in `place`. */
export function pluginPanelsIn(
  place: PanelPlace,
  plugins = usePluginsStore.getState(),
): PluginPanelKey[] {
  return pluginPanels(plugins).flatMap(({ key, panel }) => (panel.place === place ? [key] : []));
}

export function isToolbarAppItem(id: string): id is ToolbarAppItemId {
  return (TOOLBAR_APP_ITEMS as readonly string[]).includes(id) || pluginPlace(id) === "right";
}

/** Whether `id` names a toolbar item: a tool panel or an app-wide button. */
export function isToolbarItem(id: string): id is ToolbarItemId {
  return isToolbarAppItem(id) || isSidebarPanel(id);
}

/** The toolbar holding an item: its panel's zone's, or the right one for an app-wide button. */
export function itemToolbar(id: ToolbarItemId): Toolbar {
  return isToolbarAppItem(id) ? "right" : getSidebarPanelDef(id).zone;
}

/** Default toolbar entries per zone, derived from SIDEBAR_PANELS. */
export const DEFAULT_TOOLBAR_ENTRIES: Record<
  "leftEntries" | "bottomEntries",
  { panelId: PanelId }[]
> = {
  leftEntries: panelsInZone("left").map((panelId) => ({ panelId })),
  bottomEntries: panelsInZone("bottom").map((panelId) => ({ panelId })),
};

function defaultActive(zone: SidebarZone): PanelId | null {
  return SIDEBAR_PANELS.find((def) => def.zone === zone && def.defaultActive)?.id ?? null;
}

/** Default active panel per zone (first `defaultActive: true` panel, or null). */
export const DEFAULT_ACTIVE_LEFT: PanelId | null = defaultActive("left");

export const DEFAULT_ACTIVE_BOTTOM: PanelId | null = defaultActive("bottom");

/** All sidebar zones. Use this instead of inline `["left", "bottom"] as const`. */
export const SIDEBAR_ZONES: readonly SidebarZone[] = ["left", "bottom"];

/** Initial size for each zone (width for the left one, height for the bottom one). */
export const ZONE_INITIAL_SIZES = { left: 250, bottom: 300 } as const;
/** The smallest an open zone can be dragged: the left zone's width, the bottom zone's height. */
export const ZONE_MIN_SIZES = { left: 220, bottom: 120 } as const;

/** Whether `id` names a tool panel there is now: one of SIDEBAR_PANELS, or a plugin's. */
export function isSidebarPanel(id: string): id is PanelId {
  const place = pluginPlace(id);
  return panelDefMap.has(id as PanelId) || place === "left" || place === "bottom";
}

function pluginPanelDef(id: PanelId): SidebarPanelDef | undefined {
  const panel = findPluginPanel(id)?.panel;
  if (panel?.place !== "left" && panel?.place !== "bottom") return undefined;
  const { title, icon, place } = panel;
  return { id, label: title, icon: pluginIcon(icon), zone: place, defaultActive: false };
}

/** A sidebar panel's definition. */
export function getSidebarPanelDef(panelId: PanelId): SidebarPanelDef {
  const def = panelDefMap.get(panelId) ?? pluginPanelDef(panelId);
  if (!def) throw new Error(`Unknown sidebar panel: ${panelId}`);
  return def;
}

/** Icon for a sidebar panel. */
export function getPanelIcon(panelId: PanelId): LucideIcon | undefined {
  return (panelDefMap.get(panelId) ?? pluginPanelDef(panelId))?.icon;
}

/** Label for a sidebar panel. */
export function getPanelLabel(panelId: PanelId): string | undefined {
  return (panelDefMap.get(panelId) ?? pluginPanelDef(panelId))?.label;
}
