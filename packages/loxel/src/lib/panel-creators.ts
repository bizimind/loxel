import type {
  AddPanelOptions,
  AddPanelPositionOptions,
  DockviewApi,
  DockviewGroupPanel,
  IDockviewPanel,
  PanelOptions,
} from "dockview-react";
/**
 * Imperative panel creation and lifecycle functions.
 *
 * These use the center layout on screen unless they are given another one, and read from Zustand
 * stores directly. They are module-level (not React hooks) because
 * they must run outside the React render cycle (event handlers, store actions).
 */
import { flushSync } from "react-dom";

import type { AgentOrigin } from "@/api/agent-terminal-model";
import * as api from "@/api/client";
import { fileDiffPath } from "@/api/diff-model";
import { HOME_KEY } from "@/api/home-model";
import type {
  PanelOpenOptions,
  PanelPlacement,
  PlacementTab,
  SplitDirection,
} from "@/api/panel-placement-model";
import { terminalPanelId } from "@/api/running-terminals-model";
import { type ServerId, type WorktreeRef, worktreeRef } from "@/api/worktree-ref";
import type { BrowserPanelParams } from "@/components/browser/BrowserPanel";
import { nextPanelTitle } from "@/components/dockview/default-layout";
import {
  centerLayoutServer,
  getPanelServer,
  getPanelWorktree,
} from "@/components/dockview/panel-context";
import { renameEditorCacheKey, setEditorContent } from "@/components/editor/MarkdownEditor";
import { renameDrawingCacheKey } from "@/components/excalidraw-editor/ExcalidrawEditor";
import { showToast } from "@/components/ui/toast";
import { getDisplayFilename } from "@/lib/detached-path";
import { releasePanelFocus } from "@/lib/focus-hold";
import { frontendLog } from "@/lib/frontend-logger";
import { filePanelType } from "@/lib/open-file";
import type { FilePanelType } from "@/lib/open-file";
import { requestPanelFocus } from "@/lib/panel-focus";
import { parseUnifiedDiff } from "@/lib/parse-unified-diff";
import { isWithin } from "@/lib/project-file-helpers";
import { saveEditorContent } from "@/lib/save-editor-content";
import { forgetOutboxPath } from "@/lib/save-outbox";
import { threeWayMerge } from "@/lib/three-way-merge";
import { virtualDocumentConnection, virtualDocumentTitle } from "@/lib/virtual-documents";
import type { PluginPanelKey } from "@/plugins/plugin-state";
import { queryKeys } from "@/queries/query-keys";
import { getQueryScope } from "@/queries/use-scope";
import { queryClient } from "@/query-client";
import { type LayoutKey, activeLayoutKey, layoutWorktree } from "@/store/active-worktree";
import { type BrowserControlIntent, setBrowserControlIntent } from "@/store/browser-control";
import {
  INCOGNITO_TAB_TITLE,
  closeBrowserPage,
  loadBrowserPage,
  newBrowserPanelId,
  openIncognitoTab,
} from "@/store/browser-pages";
import { retargetClosedTabs, takeLastClosedTab } from "@/store/closed-tabs";
import {
  type EditorKey,
  fileEditorKey,
  isFileTabKey,
  useEditorStateStore,
} from "@/store/editor-state";
import {
  getCenterPanelDef,
  getCenterPanelDefByType,
  panelTypeNeedsWorktree,
} from "@/store/panel-config";
import { useProjectStore } from "@/store/projects";
import { getCenterApi, getCenterApiLayoutKey } from "@/store/tools-bar";
import { useWorktreeStore } from "@/store/worktrees";

const uiLog = frontendLog.child("ui");
const filesLog = frontendLog.child("files");

function invalidateDetachedFiles(): void {
  const { activeProject, activeWorktree } = getQueryScope();
  queryClient.invalidateQueries({
    queryKey: queryKeys.detachedFiles(activeProject, activeWorktree),
  });
}

// -- Concurrency guards (module-level, not useRef — these run outside React) --

let creatingEditor = false;
let creatingDrawing = false;
let creatingCodeEditor = false;

// -- Placement --

/** `addPanel` direction for each split direction. */
const ADD_DIRECTION = {
  right: "right",
  left: "left",
  up: "above",
  down: "below",
} as const satisfies Record<SplitDirection, string>;

/** `moveTo` position for each split direction. */
const MOVE_POSITION = {
  right: "right",
  left: "left",
  up: "top",
  down: "bottom",
} as const satisfies Record<SplitDirection, string>;

/**
 * The open tab a {@link PlacementTab} names: the one showing its file, else one with its title.
 * Among several tabs with that title, the active tab wins, then one visible in its group.
 */
function findPlacementTab(api: DockviewApi, tab: PlacementTab): IDockviewPanel | undefined {
  const byPath = tab.path ? api.panels.find((p) => getPanelFilePath(p.params) === tab.path) : null;
  if (byPath) return byPath;
  const titled = api.panels.filter((p) => p.title === tab.name);
  return (
    titled.find((p) => p === api.activePanel) ??
    titled.find((p) => p.group.activePanel === p) ??
    titled[0]
  );
}

/**
 * The tab a placement is relative to: the tab its `group` names, else the active (or first) tab.
 * A `group` naming no open tab falls back to the active tab, with a toast saying so.
 */
function placementReference(
  api: DockviewApi,
  placement: PanelPlacement | undefined,
): IDockviewPanel | undefined {
  if (placement?.group) {
    const tab = findPlacementTab(api, placement.group);
    if (tab) return tab;
    showToast(
      `No open tab matches "${placement.group.name}"; placed by the active tab instead`,
      "info",
    );
  }
  return api.activePanel ?? api.panels[0];
}

/**
 * Show an open panel and move keyboard focus into it. Activating it asks for focus by itself
 * (CenterHost), but activating the panel that is already active changes nothing, so this asks too.
 */
function activatePanel(panel: IDockviewPanel): void {
  panel.api.setActive();
  requestPanelFocus(panel.id, panel.view.content.element);
}

/**
 * Run a layout change opened without focus, leaving the user where they were. The active tab is
 * activated again if the change activated another: closing an active tab activates its group, and
 * dockview ignores `skipSetActive` for moves into a new split. DOM focus is handed back if the
 * change dropped it: a split can re-parent the focused group's element, which blurs it. A change
 * that closed the active tab (a replace of it) leaves its replacement showing.
 */
export function keepingUserFocus<T>(dv: DockviewApi, focus: boolean, change: () => T): T {
  if (focus) return change();
  const active = dv.activePanel;
  const focused = document.activeElement;
  const result = change();
  if (active && dv.activePanel !== active && dv.getPanel(active.id) === active) {
    active.api.setActive();
  }
  if (focused instanceof HTMLElement && focused.isConnected && document.activeElement !== focused) {
    focused.focus({ preventScroll: true });
  }
  return result;
}

/**
 * Where to add a panel relative to `ref`: a tab in its group by default, a new group beside it for
 * `split`, or right after it for `replace` (the caller then closes it).
 */
function placedPosition(
  ref: IDockviewPanel,
  placement: PanelPlacement | undefined,
): AddPanelPositionOptions {
  if (placement?.split) {
    return { referencePanel: ref.id, direction: ADD_DIRECTION[placement.split] };
  }
  if (placement?.replace) {
    return { referenceGroup: ref.group, index: ref.group.panels.indexOf(ref) + 1 };
  }
  return { referencePanel: ref.id, direction: "within" };
}

/** The latest placement batch, and the id of the group it opened in. */
let latestBatch: { id: string; groupId: string } | null = null;

/** The group a batched placement joins: its batch's, if that is still open in this layout. */
function batchGroup(
  dv: DockviewApi,
  placement: PanelPlacement | undefined,
): DockviewGroupPanel | undefined {
  if (!latestBatch || latestBatch.id !== placement?.batch) return undefined;
  const { groupId } = latestBatch;
  return dv.groups.find((group) => group.id === groupId);
}

/** Remember where the first panel of a batch went, for the rest of it. */
function rememberBatch(placement: PanelPlacement | undefined, group: DockviewGroupPanel): void {
  if (placement?.batch) latestBatch = { id: placement.batch, groupId: group.id };
}

/**
 * Add a panel where `placement` asks, closing the tab it replaces. With no tab open at all the
 * panel simply opens. Without `focus` it is added without activating it or its group.
 */
function addPlacedPanel(
  dv: DockviewApi,
  placement: PanelPlacement | undefined,
  options: PanelOptions,
  focus = true,
): IDockviewPanel {
  const joined = batchGroup(dv, placement);
  const ref = joined ? undefined : placementReference(dv, placement);
  return keepingUserFocus(dv, focus, () => {
    const add = () =>
      dv.addPanel({
        ...options,
        position: joined ? { referenceGroup: joined } : ref && placedPosition(ref, placement),
        inactive: !focus,
      });
    // A new split animates open with the panel's content in it (layout-change-animation.ts),
    // which React draws at once here
    const panel = placement?.split ? flushSync(add) : add();
    if (!joined) rememberBatch(placement, panel.group);
    // Added before closing, so a group holding only the replaced tab isn't removed in between.
    if (ref && placement?.replace) ref.api.close();
    return panel;
  });
}

/**
 * Move an open tab where `placement` asks, as {@link addPlacedPanel} would add it (`loxel` naming
 * a file whose tab is already open), and activate it unless opened without `focus`. A tab placed
 * relative to itself only moves for a split, off a group it shares with other tabs (like the
 * `panel.move.new*` actions).
 */
function movePlacedPanel(
  dv: DockviewApi,
  panel: IDockviewPanel,
  placement: PanelPlacement,
  focus: boolean,
): void {
  const joined = batchGroup(dv, placement);
  const ref = joined ? undefined : placementReference(dv, placement);
  const skipSetActive = !focus;
  keepingUserFocus(dv, focus, () => {
    if (joined) {
      if (panel.group !== joined) {
        panel.api.moveTo({ group: joined, position: "center", skipSetActive });
      }
    } else if (ref === panel) {
      if (placement.split && panel.group.panels.length > 1) {
        panel.api.moveTo({
          group: panel.group,
          position: MOVE_POSITION[placement.split],
          skipSetActive,
        });
      }
    } else if (ref) {
      if (placement.split) {
        panel.api.moveTo({
          group: ref.group,
          position: MOVE_POSITION[placement.split],
          skipSetActive,
        });
      } else if (placement.replace) {
        panel.api.moveTo({
          group: ref.group,
          position: "center",
          index: ref.group.panels.indexOf(ref),
          skipSetActive,
        });
        ref.api.close();
      } else if (panel.group !== ref.group) {
        panel.api.moveTo({ group: ref.group, position: "center", skipSetActive });
      }
    }
  });
  if (!joined) rememberBatch(placement, panel.group);
  if (focus) activatePanel(panel);
}

// -- Panel creators --

/** A worktree's (or Home's) center layout, on screen or not. */
export interface CenterLayout {
  dv: DockviewApi;
  layoutKey: LayoutKey;
}

function shownLayout(): CenterLayout | null {
  const dv = getCenterApi();
  const layoutKey = getCenterApiLayoutKey();
  return dv && layoutKey ? { dv, layoutKey } : null;
}

/** `layout` if it can hold a panel of `type`, else null. Home can't hold panels that need a worktree. */
function layoutFor(type: string, layout: CenterLayout | null): CenterLayout | null {
  if (!layout) return null;
  return layoutWorktree(layout.layoutKey) || !panelTypeNeedsWorktree(type) ? layout : null;
}

/** The center layout shown, if it can hold a panel of `type`. */
function centerApiFor(type: string): DockviewApi | null {
  return layoutFor(type, shownLayout())?.dv ?? null;
}

export interface CreateTerminalOptions extends PanelOpenOptions {
  /** Session ID to bind to; minted here when absent. The server names it for `loxel terminal`. */
  terminalId?: string;
  /** Directory the shell starts in; the active worktree when absent. */
  cwd?: string;
  title?: string;
  /** The coding agent that started it (`loxel terminal`), kept for its tab's tooltip. */
  origin?: AgentOrigin;
}

export function createTerminal(
  { placement, focus, cwd: requestedCwd, ...options }: CreateTerminalOptions = {},
  layout = shownLayout(),
): void {
  const target = layoutFor("terminal", layout);
  if (!target) return;
  const { dv: cApi, layoutKey } = target;
  const worktree = layoutWorktree(layoutKey);
  const worktreePath = worktree?.path;
  // A Home terminal belongs to no worktree and starts in the user's home directory.
  const cwd = requestedCwd ?? (worktreePath ? undefined : useProjectStore.getState().homeDir);
  if (!worktreePath && !cwd) return;

  const terminalId = options.terminalId ?? crypto.randomUUID();
  const title = options.title ?? nextPanelTitle(cApi, "Terminal");
  const panelId = terminalPanelId(terminalId);
  // The open inbox can send a terminal again if the window reloaded before confirming it.
  if (cApi.getPanel(panelId)) return;

  uiLog.info("Panel created", { panelType: "terminal", panelId, terminalId, cwd });

  addPlacedPanel(
    cApi,
    placement,
    {
      id: panelId,
      component: "terminal",
      tabComponent: "terminalTab",
      title,
      params: {
        terminalId,
        ...(worktreePath ? { worktreePath } : {}),
        ...(cwd && cwd !== worktreePath ? { cwd } : {}),
        ...(options.origin ? { origin: options.origin } : {}),
      },
    },
    focus,
  );
}

export async function createEditor(options?: {
  content?: string;
  title?: string;
  placement?: PanelPlacement;
}): Promise<void> {
  const dv = getCenterApi();
  if (!dv || creatingEditor) return;
  creatingEditor = true;
  try {
    const active = useWorktreeStore.getState().activeWorktree;
    const wt = active?.path;
    // In Home the plan is one of Home's drafts, which belong to no worktree: the server of Home's
    // layout keeps them, under the `HOME_KEY` scope.
    const drafts = active ?? worktreeRef(centerLayoutServer(), HOME_KEY);
    const { name, path: filePath } = await api.createDetachedFile(drafts, {
      prefix: "Note",
      ext: "md",
      content: options?.content ?? "# ",
    });
    const panelId = `editor-${filePath}`;
    const title = options?.title || name;

    if (options?.content) {
      setEditorContent(fileEditorKey(centerLayoutServer(), filePath), options.content);
    }

    addPlacedPanel(dv, options?.placement, {
      id: panelId,
      component: "editor",
      tabComponent: "markdownEditorTab",
      title,
      params: { filePath, ...(wt ? { worktreePath: wt } : {}) },
    });
    uiLog.info("Panel created", { panelType: "editor", panelId, filePath });

    invalidateDetachedFiles();
  } catch (err) {
    uiLog.error("Failed to create editor", { error: err instanceof Error ? err : undefined });
  } finally {
    creatingEditor = false;
  }
}

export async function createDrawing(placement?: PanelPlacement): Promise<void> {
  const dv = getCenterApi();
  if (!dv || creatingDrawing) return;
  creatingDrawing = true;
  try {
    const emptyExcalidraw = JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "loxel",
      elements: [],
      appState: { viewBackgroundColor: "transparent" },
      files: {},
    });
    const active = useWorktreeStore.getState().activeWorktree;
    if (!active) return;
    const wt = active.path;
    const { name, path: filePath } = await api.createDetachedFile(active, {
      prefix: "Drawing",
      ext: "excalidraw",
      content: emptyExcalidraw,
    });
    const panelId = `drawing-${filePath}`;

    addPlacedPanel(dv, placement, {
      id: panelId,
      component: "excalidraw",
      tabComponent: "excalidrawEditorTab",
      title: name,
      params: { filePath, worktreePath: wt },
    });
    uiLog.info("Panel created", { panelType: "excalidraw", panelId, filePath });

    invalidateDetachedFiles();
  } catch (err) {
    uiLog.error("Failed to create drawing", { error: err instanceof Error ? err : undefined });
  } finally {
    creatingDrawing = false;
  }
}

/**
 * A new browser panel showing `url`, for `addPanel`. An incognito one's params and title are a
 * placeholder that is saved with the layout: its URL is kept in memory (`openIncognitoTab`).
 */
function browserPanelOptions(
  { dv, layoutKey }: CenterLayout,
  url: string,
  incognito: boolean,
  id = newBrowserPanelId(),
): PanelOptions {
  if (incognito) openIncognitoTab(id, layoutKey, url);
  const params: BrowserPanelParams = incognito ? { url: "", incognito: true } : { url };
  return {
    id,
    component: "browser",
    tabComponent: "browserTab",
    title: incognito ? INCOGNITO_TAB_TITLE : nextPanelTitle(dv, "Browser"),
    params,
  };
}

/**
 * Add browser panel `id` to `layoutKey`'s layout with `add`. If that fails, its in-memory incognito
 * entry is removed too, because it would keep the incognito session alive without a tab. With a
 * `control` intent the page loads at once, even if the panel isn't shown.
 */
function addBrowserPanel(
  id: string,
  layoutKey: LayoutKey,
  add: () => unknown,
  { url, incognito, control }: { url: string; incognito: boolean; control?: BrowserControlIntent },
): void {
  if (control) setBrowserControlIntent(id, control);
  try {
    add();
  } catch (error) {
    closeBrowserPage(id);
    throw error;
  }
  if (control) loadBrowserPage(id, { layoutKey, url, incognito });
}

export interface CreateBrowserOptions extends PanelOpenOptions {
  incognito?: boolean;
  /** The new panel's id, when chosen ahead. */
  panelId?: string;
  /** What browser control opens the tab for (see `store/browser-control.ts`). */
  control?: BrowserControlIntent;
}

/**
 * Open a new browser panel on `url` (blank by default), an incognito tab with `incognito`, in
 * `layout`. Returns its panel id, or undefined when there is no center layout to open it in.
 */
export function createBrowser(
  url?: string,
  { placement, focus, incognito = false, panelId, control }: CreateBrowserOptions = {},
  layout = shownLayout(),
): string | undefined {
  if (!layout) return undefined;
  const { dv, layoutKey } = layout;
  const pageUrl = url || "about:blank";
  const options = browserPanelOptions(layout, pageUrl, incognito, panelId);
  addBrowserPanel(options.id, layoutKey, () => addPlacedPanel(dv, placement, options, focus), {
    url: pageUrl,
    incognito,
    control,
  });
  uiLog.info("Panel created", { panelType: "browser", panelId: options.id });
  return options.id;
}

export interface OpenBrowserTabOptions {
  /** The browser panel the URL came from: the new tab opens right after it, in its group. */
  sourcePanelId: string;
  /** Focus the new tab. By default it opens in the background, like a browser's new-tab links. */
  activate?: boolean;
  /** Open an incognito tab. */
  incognito?: boolean;
  /** What browser control opens the tab for (see `store/browser-control.ts`). */
  control?: BrowserControlIntent;
}

/** The tab most recently opened from each browser panel, so repeated opens keep their order. */
const lastTabOpenedFrom = new Map<string, string>();

/**
 * Open a URL in a new browser tab next to the browser panel it came from, in `layout`. Returns its
 * panel id, or undefined when there is no center layout to open it in.
 */
export function openBrowserTab(
  url: string,
  { sourcePanelId, activate = false, incognito = false, control }: OpenBrowserTabOptions,
  layout = shownLayout(),
): string | undefined {
  // The page asked for it at the user's click, which the window does not see.
  if (activate) releasePanelFocus();
  if (!layout) return undefined;
  const { dv, layoutKey } = layout;
  const source = dv.getPanel(sourcePanelId);
  if (!source) return createBrowser(url, { incognito, control }, layout);

  // Go after the tab last opened from the source if it is still to the source's right, so links
  // opened one after another line up in the order they were opened.
  const tabs = source.group.panels;
  const sourceIndex = tabs.indexOf(source);
  const lastOpenedIndex = tabs.findIndex((p) => p.id === lastTabOpenedFrom.get(sourcePanelId));
  const index = Math.max(sourceIndex, lastOpenedIndex) + 1;

  const options = browserPanelOptions(layout, url, incognito);
  addBrowserPanel(
    options.id,
    layoutKey,
    () =>
      dv.addPanel({
        ...options,
        position: { referenceGroup: source.group, direction: "within", index },
        inactive: !activate,
      }),
    { url, incognito, control },
  );
  uiLog.info("Panel created", { panelType: "browser", panelId: options.id });
  lastTabOpenedFrom.set(sourcePanelId, options.id);
  return options.id;
}

export async function createCodeEditor(options?: {
  ext?: string;
  placement?: PanelPlacement;
}): Promise<void> {
  const dv = getCenterApi();
  if (!dv || creatingCodeEditor) return;
  creatingCodeEditor = true;
  try {
    const active = useWorktreeStore.getState().activeWorktree;
    if (!active) return;
    const wt = active.path;
    const { name, path: filePath } = await api.createDetachedFile(active, {
      prefix: "Untitled",
      ext: options?.ext,
      content: "",
    });
    const panelId = `codeeditor-${filePath}`;

    addPlacedPanel(dv, options?.placement, {
      id: panelId,
      component: "codeEditor",
      tabComponent: "codeEditorTab",
      title: name,
      params: { filePath, worktreePath: wt },
    });
    uiLog.info("Panel created", { panelType: "codeEditor", panelId, filePath });

    invalidateDetachedFiles();
  } catch (err) {
    uiLog.error("Failed to create code editor", { error: err instanceof Error ? err : undefined });
  } finally {
    creatingCodeEditor = false;
  }
}

// -- Reopening closed tabs --

/**
 * Bring back the current worktree's most recently closed tab, active, where it was: at its old
 * index if its group is still there, else as a tab of the active group. Its panel state comes back
 * through its params; a terminal's session ended with the tab, so it opens a new one under the
 * same title. The tabs of a removed group follow the first one reopened, keeping their order.
 */
export function reopenClosedTab(): void {
  const dv = getCenterApi();
  const layoutKey = getCenterApiLayoutKey();
  // While switching worktrees the center is about to be replaced, and the panel with it.
  if (!dv || !layoutKey || layoutKey !== activeLayoutKey()) return;
  const worktree = layoutWorktree(layoutKey);
  const tab = takeLastClosedTab(worktree, (id) => dv.getPanel(id) !== undefined);
  if (!tab) return;

  const { groupId, index, ...options } = tab;
  if (getCenterPanelDef(options.id)?.type === "terminal") {
    const terminalId = crypto.randomUUID();
    options.id = terminalPanelId(terminalId);
    options.params = { ...options.params, terminalId };
    options.title ??= nextPanelTitle(dv, "Terminal");
  }

  const group = dv.getGroup(groupId);
  const panel = group
    ? dv.addPanel({
        ...options,
        position: { referenceGroup: groupId, index: Math.min(index, group.panels.length) },
      })
    : addPlacedPanel(dv, undefined, options);
  if (panel.group.id !== groupId) {
    const newIndex = panel.group.panels.indexOf(panel);
    retargetClosedTabs(worktree, groupId, panel.group.id, newIndex - index);
  }
  uiLog.info("Panel reopened", { panelId: options.id });
}

// -- File-backed panel opener --

/** An exact slot for a new file-backed panel, e.g. a moved file's tab taking its old tab's place. */
type FileBackedSlot = Required<Pick<AddPanelOptions, "position" | "inactive">>;

interface OpenFileBackedOptions extends PanelOpenOptions {
  params?: { line?: number; column?: number; movedFrom?: string };
  /** Where a new tab goes, overriding `placement`. */
  slot?: FileBackedSlot;
}

/**
 * Open or focus a file-backed center panel in `layout`, deduplicating by path. Returns the panel,
 * or undefined when there is no center layout.
 */
export function openFileBacked(
  type: FilePanelType,
  filePath: string,
  { params, slot, placement, focus = true }: OpenFileBackedOptions = {},
  layout = shownLayout(),
): IDockviewPanel | undefined {
  const target = layoutFor(type, layout);
  if (!target) {
    uiLog.warn("No editor area here can show the file", { panelType: type, filePath });
    return undefined;
  }
  const { dv: cApi, layoutKey } = target;
  const def = getCenterPanelDefByType(type);
  if (!def) return undefined;
  const panelId = `${def.idPrefix}${filePath}`;
  const existing = cApi.getPanel(panelId);
  if (existing) {
    if (placement) movePlacedPanel(cApi, existing, placement, focus);
    else if (focus) activatePanel(existing);
    if (params?.line) {
      existing.api.updateParameters({ line: params.line, column: params.column });
    }
    return existing;
  }
  const options = {
    id: panelId,
    component: def.component,
    tabComponent: def.tabComponent,
    title: getDisplayFilename(filePath),
    params: { filePath, worktreePath: layoutWorktree(layoutKey)?.path ?? null, ...params },
  };
  return slot
    ? cApi.addPanel({ ...options, ...slot })
    : addPlacedPanel(cApi, placement, options, focus);
}

/**
 * Open or focus the tab of a language server's read-only document, deduplicating by URI. The tab is
 * tied to the connection that serves the document now; without one nothing opens.
 */
export function openVirtualDocument(
  uri: string,
  { line, column }: { line?: number; column?: number } = {},
): void {
  const cApi = centerApiFor("virtualDocument");
  const connection = virtualDocumentConnection(uri);
  if (!cApi || !connection) return;
  const panelId = `virtual-document-${uri}`;
  const existing = cApi.getPanel(panelId);
  if (existing) {
    activatePanel(existing);
    if (line) existing.api.updateParameters({ line, column });
    return;
  }
  addPlacedPanel(cApi, undefined, {
    id: panelId,
    component: "virtualDocument",
    tabComponent: "virtualDocumentTab",
    title: virtualDocumentTitle(uri),
    params: { uri, connectionId: connection.id, line, column },
  });
  uiLog.info("Panel created", { panelType: "virtualDocument" });
}

// -- File lifecycle handlers --

function getPanelFilePath(params: unknown): string | undefined {
  if (typeof params !== "object" || params === null || !("filePath" in params)) return undefined;
  const { filePath } = params as Record<string, unknown>;
  return typeof filePath === "string" ? filePath : undefined;
}

/** Whether `panel` is the file tab of `server`'s `path`. */
function isFilePanelOf(panel: IDockviewPanel, server: ServerId, path: string): boolean {
  return getPanelFilePath(panel.params) === path && getPanelServer(panel) === server;
}

/**
 * Old paths whose move is being applied, by server (`fileEditorKey`); a second report of the same
 * move is ignored.
 */
const movesInProgress = new Set<EditorKey>();

/**
 * Handle file-moved events: migrate caches and replace the old panel with one for the new path
 * in the old tab's place. The new tab is visible only if the old one was, and the move never
 * changes which group is active. Idempotent: an in-app move is reported both locally and by the
 * server, and the second report finds the move in progress or no tab on the old path.
 *
 * Unsaved edits are carried to the new path (see `carryPendingEdit`); if they conflict with
 * what is now on disk there, the tab is not moved and shows its old path as deleted.
 *
 * `announce` (a move made outside Loxel) records the old path in the new tab's `movedFrom`
 * parameter, which its editor shows until dismissed. Only tabs of `server`, where the file moved,
 * follow it. Resolves to whether the tab was replaced.
 */
export async function handleFileMoved(
  server: ServerId,
  oldPath: string,
  newPath: string,
  options?: { announce?: boolean },
): Promise<boolean> {
  const dv = getCenterApi();
  const oldKey = fileEditorKey(server, oldPath);
  if (!dv || movesInProgress.has(oldKey)) return false;
  markOtherViewsDeleted(server, oldPath);

  const oldPanel = dv.panels.find((p) => isFilePanelOf(p, server, oldPath));
  if (!oldPanel) return false;

  // An editor in conflict holds edits that may not overwrite the disk version, so it cannot be
  // carried over by saving; it stays on the old path, which then shows as deleted.
  const store = useEditorStateStore.getState();
  if (store.files.get(oldKey)?.state === "diverged") return false;

  // A tab already open on the new path (e.g. for a file deleted outside the app) keeps its own
  // state. A clean old tab is just dropped; one with unsaved edits stays on its old path, shown
  // as deleted, since there is no tab to carry the edits into.
  if (dv.panels.some((p) => isFilePanelOf(p, server, newPath))) {
    const oldState = store.files.get(oldKey)?.state;
    if (oldState === "dirty" || oldState === "saving") {
      store.setDeleted(oldKey, true);
      return false;
    }
    store.closeFile(oldKey);
    oldPanel.api.close();
    return false;
  }

  movesInProgress.add(oldKey);
  try {
    // From here on the old path's autosave and disk events no longer apply.
    store.setMovedTo(oldKey, newPath);
    const state = store.files.get(oldKey)?.state;
    if (state === "dirty" || state === "saving") {
      const carried = await carryPendingEdit(server, oldPath, newPath, getPanelWorktree(oldPanel));
      if (!carried) {
        const current = useEditorStateStore.getState();
        current.setMovedTo(oldKey, null);
        current.setDeleted(oldKey, true);
        return false;
      }
    }
    return replaceMovedPanel(dv, server, oldPath, newPath, options?.announce ?? false);
  } finally {
    movesInProgress.delete(oldKey);
  }
}

/**
 * Write the old editor's unsaved edits to the new path before a tab exists there, so they reach
 * the new editor as plain disk content rather than as a save it never made. Reads the new path
 * first: if another program changed the file since the editor last saw it, the edits are
 * three-way merged onto that version. Resolves false on a conflict, a failed read or a failed
 * write, leaving the edits in the old editor.
 */
async function carryPendingEdit(
  server: ServerId,
  oldPath: string,
  newPath: string,
  worktree: WorktreeRef | null,
): Promise<boolean> {
  let onDisk: string;
  try {
    ({ content: onDisk } = await api.getFileContentByPath(server, newPath, worktree));
  } catch (error: unknown) {
    filesLog.warn("Could not read a moved file; leaving its tab in place", { error, newPath });
    return false;
  }
  // Taken after the read, so edits typed meanwhile are included (autosave is off while moving).
  const entry = useEditorStateStore.getState().files.get(fileEditorKey(server, oldPath));
  const pending = entry?.takePendingEdit?.() ?? null;
  if (!entry || !pending) return true;

  // Our own versions: the last clean content, and any save of ours that landed before the move.
  const own = [entry.baseContent, ...entry.savedSnapshots.values()];
  let content = pending.content;
  if (!own.includes(onDisk)) {
    // No merge base means the editor never reconciled with disk, so its buffer may not be a
    // version of this file at all: never overwrite a change it has not seen (as `tryAutoMerge`).
    if (entry.baseContent === null) return false;
    const merged = threeWayMerge(entry.baseContent, pending.content, onDisk);
    if (!merged.ok) return false;
    content = merged.merged;
  }
  // Awaited: if the write fails, the edits must stay in the old tab rather than be dropped.
  return saveEditorContent(
    server,
    newPath,
    content,
    worktree,
    pending.options,
    fileEditorKey(server, newPath),
  );
}

/** Open the moved file's tab in the old tab's place and close the old one. */
function replaceMovedPanel(
  dv: DockviewApi,
  server: ServerId,
  oldPath: string,
  newPath: string,
  announce: boolean,
): boolean {
  // The old tab may have closed, or the new path opened, while the moved file was read.
  const oldPanel = dv.panels.find((p) => isFilePanelOf(p, server, oldPath));
  if (!oldPanel) return false;
  if (dv.panels.some((p) => isFilePanelOf(p, server, newPath))) {
    oldPanel.api.close();
    return false;
  }

  renameEditorCacheKey(fileEditorKey(server, oldPath), fileEditorKey(server, newPath));
  renameDrawingCacheKey(fileEditorKey(server, oldPath), fileEditorKey(server, newPath));

  // Add the new panel before closing the old one, so a group holding only the old panel
  // isn't removed from the layout in between.
  const { group } = oldPanel;
  const wasVisible = group.activePanel === oldPanel;
  const newPanel = openFileBacked(filePanelType(newPath), newPath, {
    params: announce ? { movedFrom: oldPath } : undefined,
    slot: {
      position: { referenceGroup: group, index: group.panels.indexOf(oldPanel) + 1 },
      inactive: true,
    },
  });
  if (newPanel && wasVisible) {
    if (dv.activeGroup === group) {
      newPanel.api.setActive();
    } else {
      group.model.openPanel(newPanel, { skipSetGroupActive: true });
    }
  }
  oldPanel.api.close();
  return newPanel !== undefined;
}

/**
 * Editors of a file other than its own tab (compare panel sides) stay on a path that was deleted
 * or moved away. Mark them deleted right away, before their content query notices, so a pending
 * autosave cannot re-create the file.
 */
function markOtherViewsDeleted(server: ServerId, path: string): void {
  const store = useEditorStateStore.getState();
  for (const [key, entry] of store.files) {
    if (entry.server !== server || isFileTabKey(key, entry)) continue;
    if (isWithin(entry.filePath, path)) store.setDeleted(key, true);
  }
}

/**
 * Handle file-deleted events: close any open panel for the deleted file/directory of `server`,
 * where it was deleted.
 */
export function handleFileDeleted(server: ServerId, filePath: string): void {
  // Edits of a deleted file still waiting to be saved would otherwise re-create it.
  forgetOutboxPath(server, filePath);
  const dv = getCenterApi();
  if (!dv) return;
  markOtherViewsDeleted(server, filePath);

  for (const panel of dv.panels) {
    const panelPath = getPanelFilePath(panel.params);
    if (panelPath === undefined || getPanelServer(panel) !== server) continue;
    if (panelPath === filePath || panelPath.startsWith(filePath + "/")) {
      useEditorStateStore.getState().closeFile(fileEditorKey(server, panelPath));
      panel.api.close();
    }
  }
}

/** Handle open-diff events: open or focus the singleton diff panel. */
export function openDiff(): void {
  const cApi = centerApiFor("diff");
  if (!cApi) return;

  const existing = cApi.getPanel("diff");
  if (existing) {
    activatePanel(existing);
    return;
  }

  const ref = cApi.activePanel ?? cApi.panels[0];
  cApi.addPanel({
    id: "diff",
    component: "diff",
    tabComponent: "diffTab",
    title: "Diff",
    position: ref ? { referencePanel: ref.id, direction: "within" } : undefined,
  });
}

/** Dockview params of a patch's diff panel: the unified diff text and the file it came from. */
export interface PatchDiffParams {
  patch: string;
  sourcePath: string;
}

/**
 * Tab title of a patch's diff panel: the file name when the patch changes one named file, and
 * otherwise (several files, or a snippet without file headers) the source file's name.
 */
export function patchDiffTitle({ patch, sourcePath }: PatchDiffParams): string {
  const paths = new Set(parseUnifiedDiff(patch)?.files.map(fileDiffPath));
  const [only] = paths;
  const name = paths.size === 1 && only ? only : sourcePath;
  return `${getDisplayFilename(name)} patch`;
}

/**
 * Open a patch's diff in its own panel, or focus the panel already showing that text from that
 * file. The panel keeps the text it opened with.
 */
export function openPatchDiff(params: PatchDiffParams): void {
  const cApi = centerApiFor("patchDiff");
  if (!cApi) return;
  const existing = cApi.panels.find((panel) => {
    const open: Partial<Record<keyof PatchDiffParams, unknown>> = panel.params ?? {};
    return (
      getCenterPanelDef(panel.id)?.type === "patchDiff" &&
      open.patch === params.patch &&
      open.sourcePath === params.sourcePath
    );
  });
  if (existing) {
    activatePanel(existing);
    return;
  }
  addPatchDiffPanel(cApi, params);
}

/**
 * Split or new-tab actions on a patch's diff panel carry no patch: open the same patch again next
 * to the panel the placement is relative to (the active one by default).
 */
export function duplicatePatchDiff(placement?: PanelPlacement): void {
  const cApi = centerApiFor("patchDiff");
  if (!cApi) return;
  const params: Partial<Record<keyof PatchDiffParams, unknown>> =
    placementReference(cApi, placement)?.params ?? {};
  const { patch, sourcePath } = params;
  if (typeof patch !== "string" || typeof sourcePath !== "string") return;
  addPatchDiffPanel(cApi, { patch, sourcePath }, placement);
}

function addPatchDiffPanel(
  cApi: DockviewApi,
  params: PatchDiffParams,
  placement?: PanelPlacement,
): void {
  const def = getCenterPanelDefByType("patchDiff")!;
  const panelId = `${def.idPrefix}${crypto.randomUUID()}`;
  addPlacedPanel(cApi, placement, {
    id: panelId,
    component: def.component,
    tabComponent: def.tabComponent,
    title: patchDiffTitle(params),
    params: { patch: params.patch, sourcePath: params.sourcePath } satisfies PatchDiffParams,
  });
  uiLog.info("Panel created", { panelType: def.type, panelId });
}

/** Open a panel comparing two files; every comparison gets its own panel. */
export function openCompareFiles(
  oldPath: string,
  newPath: string,
  placement?: PanelPlacement,
): void {
  const cApi = centerApiFor("compare");
  if (!cApi) return;

  const panelId = `compare-${crypto.randomUUID()}`;
  const worktreePath = useWorktreeStore.getState().activeWorktree?.path ?? null;
  addPlacedPanel(cApi, placement, {
    id: panelId,
    component: "compare",
    tabComponent: "compareTab",
    title: `${getDisplayFilename(oldPath)} ↔ ${getDisplayFilename(newPath)}`,
    params: { oldPath, newPath, worktreePath },
  });
  uiLog.info("Panel created", { panelType: "compare", panelId, oldPath, newPath });
}

/**
 * Split or new-tab actions on a compare panel carry no paths: open the same comparison again
 * next to the panel the placement is relative to (the active one by default).
 */
export function duplicateComparison(placement?: PanelPlacement): void {
  const cApi = centerApiFor("compare");
  if (!cApi) return;
  const params: unknown = placementReference(cApi, placement)?.params;
  if (typeof params !== "object" || params === null) return;
  const { oldPath, newPath } = params as Record<string, unknown>;
  if (typeof oldPath !== "string" || typeof newPath !== "string") return;
  openCompareFiles(oldPath, newPath, placement);
}

/** Open or focus the singleton LocalDb panel. */
export function openLocalDb(): void {
  const cApi = centerApiFor("localDb");
  if (!cApi) return;

  const existing = cApi.getPanel("localdb-main");
  if (existing) {
    activatePanel(existing);
    return;
  }

  const ref = cApi.activePanel ?? cApi.panels[0];
  cApi.addPanel({
    id: "localdb-main",
    component: "localDb",
    tabComponent: "localDbTab",
    title: "Database",
    position: ref ? { referencePanel: ref.id, direction: "within" } : undefined,
  });
}

export interface PluginTabParams {
  panel: PluginPanelKey;
  /** What the plugin opened the panel with. Saved with the layout. */
  input?: unknown;
}

/** Open or focus the tab of a plugin's panel. Each panel has one tab per worktree. */
export function openPluginTab(panel: PluginPanelKey, title: string, input?: unknown): void {
  const cApi = centerApiFor("plugin");
  if (!cApi) {
    showToast("Open a worktree to use this panel");
    return;
  }
  const id = `plugin-${panel.slice("plugin:".length)}`;
  const existing = cApi.getPanel(id);
  if (existing) {
    if (input !== undefined) existing.api.updateParameters({ input });
    activatePanel(existing);
    return;
  }
  const params: PluginTabParams = { panel, ...(input === undefined ? {} : { input }) };
  const options = { id, component: "plugin", tabComponent: "pluginTab", title, params };
  addPlacedPanel(cApi, undefined, options);
}
