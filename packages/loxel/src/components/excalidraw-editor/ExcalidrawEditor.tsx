import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
/**
 * Excalidraw drawing editor with file persistence.
 * Content is cached per filePath across layout swaps, with disk as source of truth.
 */
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type { AppState, BinaryFiles } from "@excalidraw/excalidraw/types";
import { skipToken, useQuery } from "@tanstack/react-query";
import type { DockviewPanelApi } from "dockview-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { getRepoTrust } from "@/api/repo-trust-client";
import { usePanelWorktree } from "@/components/dockview/panel-context";
import { ConflictBanner } from "@/components/editor/ConflictBanner";
import { DeletedFileBanner } from "@/components/editor/DeletedFileBanner";
import { EditorBanner } from "@/components/editor/EditorBanner";
import { MovedFileBanner } from "@/components/editor/MovedFileBanner";
import { SaveRefusedBanner } from "@/components/editor/SaveRefusedBanner";
import { useDiskSyncedContent } from "@/hooks/use-disk-synced-content";
import { usePanelActivationFocus } from "@/hooks/usePanelActivationFocus";
import { queryKeys } from "@/queries/query-keys";
import { useProjectRef } from "@/queries/use-scope";
import { type EditorKey, useEditorStateStore } from "@/store/editor-state";
import { useUIStore } from "@/store/ui";

import "@/styles/excalidraw-theme.css";

/** Lazy-loaded wrapper that renders Excalidraw with a custom MainMenu (no Open/Save/links). */
const ExcalidrawWithMenu = lazy(() =>
  Promise.all([import("@excalidraw/excalidraw"), import("@excalidraw/excalidraw/index.css")]).then(
    ([mod]) => {
      const { Excalidraw, MainMenu } = mod;
      function ExcalidrawCustomMenu(props: React.ComponentProps<typeof Excalidraw>) {
        return (
          <Excalidraw {...props}>
            <MainMenu>
              <MainMenu.DefaultItems.SaveAsImage />
              <MainMenu.DefaultItems.SearchMenu />
              <MainMenu.DefaultItems.Help />
              <MainMenu.DefaultItems.ClearCanvas />
              <MainMenu.Separator />
              <MainMenu.DefaultItems.ChangeCanvasBackground />
            </MainMenu>
          </Excalidraw>
        );
      }
      return { default: ExcalidrawCustomMenu };
    },
  ),
);

/**
 * Open the link on a drawing's element. Excalidraw's own way (a blank window it then sends to the
 * link) never gets past Loxel's windows, so a link to an element of this drawing scrolls to it, and
 * any other link opens the way every link in the app does: in the system browser, or a browser
 * panel with Cmd held.
 */
function openElementLink(
  api: ExcalidrawImperativeAPI | null,
  link: string | null,
  event: CustomEvent,
): void {
  if (!link) return;
  event.preventDefault();
  // Excalidraw names the element in an `element` query parameter on the page's own URL.
  const url = URL.parse(link, location.href);
  if (url?.origin === location.origin && url.searchParams.has("element")) {
    api?.scrollToContent(url.href);
  } else {
    window.open(link);
  }
}

/** Sum of element versions — equivalent to excalidraw's getSceneVersion, inlined to avoid static import. */
function sceneVersion(elements: readonly { version: number }[]): number {
  let v = 0;
  for (const el of elements) v += el.version;
  return v;
}

interface ExcalidrawData {
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
}

/**
 * In-memory content cache keyed by the file's tab key (`fileEditorKey`: its server and absolute
 * path). Secondary cache — disk is source of truth.
 * Preserves drawing content across layout swaps.
 */
const drawingContentCache = new Map<EditorKey, ExcalidrawData>();

/** Pre-seed the content cache so a new drawing of the file `key` opens with the given data. */
export function setDrawingContent(key: EditorKey, data: ExcalidrawData): void {
  drawingContentCache.set(key, data);
}

/** Migrate a cache entry when a file is moved (e.g., draft → project), by tab key. */
export function renameDrawingCacheKey(oldKey: EditorKey, newKey: EditorKey): void {
  const content = drawingContentCache.get(oldKey);
  if (content !== undefined) {
    drawingContentCache.set(newKey, content);
    drawingContentCache.delete(oldKey);
  }
}

/**
 * Module-level flag set during layout teardown to suppress onChange handlers.
 * Excalidraw fires onChange with empty elements during api.clear(), which would
 * corrupt the cache and schedule saves of empty content. This flag prevents
 * handleChange from processing those events.
 */
let drawingTeardownActive = false;

/**
 * Snapshot all drawing cache entries, run the callback, then fully restore them.
 * Excalidraw fires onChange with empty elements during teardown (api.clear),
 * which corrupts the cache. Full restore is required (not selective) because
 * teardown may write corrupt entries under new-scope keys that wouldn't exist
 * in the snapshot.
 *
 * The drawingTeardownActive flag suppresses onChange handlers during the callback,
 * preventing markDirty / autosave scheduling of corrupt data.
 */
export function withDrawingCachePreserved(callback: () => void): void {
  const snapshot = new Map(drawingContentCache);
  drawingTeardownActive = true;
  try {
    callback();
  } finally {
    drawingTeardownActive = false;
    drawingContentCache.clear();
    for (const [id, data] of snapshot) {
      drawingContentCache.set(id, data);
    }
  }
}

/** Serialize ExcalidrawData to .excalidraw JSON format. */
function serializeExcalidraw(data: ExcalidrawData): string {
  return JSON.stringify(
    {
      type: "excalidraw",
      version: 2,
      source: "loxel",
      elements: data.elements,
      appState: { viewBackgroundColor: data.appState.viewBackgroundColor ?? "transparent" },
      files: data.files,
    },
    null,
    2,
  );
}

const EMPTY_DATA: ExcalidrawData = {
  elements: [],
  appState: { viewBackgroundColor: "transparent" },
  files: {},
};

/** Deserialize .excalidraw JSON to ExcalidrawData with runtime validation. */
function deserializeExcalidraw(content: string): ExcalidrawData {
  const parsed: unknown = JSON.parse(content);
  if (typeof parsed !== "object" || parsed === null) return EMPTY_DATA;

  const obj = parsed as Record<string, unknown>;

  // Validate elements: must be an array of objects with at least id, type, version
  let elements: ExcalidrawElement[] = [];
  if (Array.isArray(obj.elements)) {
    elements = obj.elements.filter(
      (el): el is ExcalidrawElement =>
        typeof el === "object" &&
        el !== null &&
        typeof (el as Record<string, unknown>).id === "string" &&
        typeof (el as Record<string, unknown>).type === "string" &&
        typeof (el as Record<string, unknown>).version === "number",
    );
  }

  // Validate appState: must be an object, extract only known-safe fields
  let appState: Partial<AppState> = { viewBackgroundColor: "transparent" };
  if (typeof obj.appState === "object" && obj.appState !== null) {
    const raw = obj.appState as Record<string, unknown>;
    if (typeof raw.viewBackgroundColor === "string") {
      appState = { viewBackgroundColor: raw.viewBackgroundColor };
    }
  }

  // Validate files: BinaryFileData requires id, dataURL, mimeType, created
  let files: BinaryFiles = {};
  if (typeof obj.files === "object" && obj.files !== null && !Array.isArray(obj.files)) {
    const raw = obj.files as Record<string, unknown>;
    const validated: BinaryFiles = {};
    for (const [key, val] of Object.entries(raw)) {
      if (typeof val !== "object" || val === null) continue;
      const f = val as Record<string, unknown>;
      if (
        typeof f.id === "string" &&
        typeof f.dataURL === "string" &&
        typeof f.mimeType === "string" &&
        typeof f.created === "number"
      ) {
        validated[key] = val as BinaryFiles[string];
      }
    }
    files = validated;
  }

  return { elements, appState, files };
}

/**
 * `iframe` elements (Excalidraw's "magic frames") render HTML stored in the drawing, scripts
 * included, as soon as they are on screen. Until the repository is trusted or the user loads them,
 * Excalidraw gets each one with its `customData` moved aside under this key and a "not loaded"
 * state in its place. The original goes back before every save, so the file keeps it unchanged.
 */
const HELD_CUSTOM_DATA = "loxelHeldCustomData";
const HTML_NOT_LOADED = {
  status: "error",
  code: "ERR_NOT_LOADED",
  message: "Embedded HTML is not loaded. Use Load above the drawing to show it.",
} as const;

const HTML_NOT_LOADED_JSON = JSON.stringify(HTML_NOT_LOADED);

/**
 * An `iframe` element held back by {@link holdHtml}: Excalidraw renders only Loxel's own "not
 * loaded" state for it. Own properties only, so nothing a file writes passes for held while
 * Excalidraw would still find the file's own data.
 */
function isHtmlHeld(el: ExcalidrawElement): boolean {
  const data: unknown = el.customData;
  if (el.type !== "iframe" || typeof data !== "object" || data === null) return false;
  const shown: unknown = Object.getOwnPropertyDescriptor(data, "generationData")?.value;
  return Object.hasOwn(data, HELD_CUSTOM_DATA) && JSON.stringify(shown) === HTML_NOT_LOADED_JSON;
}

/** `elements` with the `customData` of every `iframe` element held back. */
function holdHtml(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] {
  return elements.map((el) =>
    el.type === "iframe" && !isHtmlHeld(el)
      ? {
          ...el,
          customData: { [HELD_CUSTOM_DATA]: el.customData, generationData: HTML_NOT_LOADED },
        }
      : el,
  );
}

/** `elements` with every held-back `iframe` element's original `customData` back in place. */
function restoreHtml(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] {
  return elements.map((el) =>
    isHtmlHeld(el) ? { ...el, customData: el.customData?.[HELD_CUSTOM_DATA] } : el,
  );
}

/**
 * Apply ExcalidrawData to the Excalidraw imperative API and return the version of the scene it
 * loaded. `updateScene` fills in missing fractional indices and bumps the version of each element
 * it fixes, so the loaded version can differ from `data`'s.
 */
function applyScene(
  apiRef: React.MutableRefObject<ExcalidrawImperativeAPI | null>,
  data: ExcalidrawData,
  htmlAllowed: boolean,
): number {
  const scene: Record<string, unknown> = {
    elements: htmlAllowed ? data.elements : holdHtml(data.elements),
  };
  if (data.appState.viewBackgroundColor !== undefined) {
    scene.appState = { viewBackgroundColor: data.appState.viewBackgroundColor };
  }
  const api = apiRef.current;
  if (!api) return sceneVersion(data.elements);
  api.updateScene(scene as Parameters<typeof api.updateScene>[0]);
  return sceneVersion(api.getSceneElementsIncludingDeleted());
}

interface ExcalidrawEditorProps {
  filePath: string;
  /** Previous path when the file was moved outside Loxel (tab parameter); shows a notice. */
  movedFrom?: string;
  onClose?: () => void;
  onCreateNew?: () => void;
  panelApi: DockviewPanelApi;
}

export function ExcalidrawEditor({
  filePath,
  movedFrom,
  onClose,
  onCreateNew,
  panelApi,
}: ExcalidrawEditorProps) {
  const darkMode = useUIStore((s) => s.darkMode);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastVersionRef = useRef(0);
  // False until Excalidraw reports the scene it loaded from initialData (see handleChange).
  const sceneLoadedRef = useRef(false);
  const excalidrawApiRef = useRef<ExcalidrawImperativeAPI | null>(null);

  // HTML in the drawing's `iframe` elements runs once the repository is trusted or the user loads it.
  const worktree = usePanelWorktree();
  const project = useProjectRef(worktree);
  const { data: trust, isLoading: trustLoading } = useQuery({
    queryKey: queryKeys.repoTrust(project, worktree),
    queryFn: worktree ? () => getRepoTrust(worktree) : skipToken,
    staleTime: Infinity, // WebSocket bridge invalidates it on repo_trust_changed
  });
  // Times the user clicked Load. Showing or holding back the HTML remounts Excalidraw from the
  // content cache, which holds the original: a fresh scene and undo history, with nothing changed.
  const [htmlLoads, setHtmlLoads] = useState(0);
  const [hasHeldHtml, setHasHeldHtml] = useState(false);
  const htmlAllowed = trust?.decision === "trusted" || htmlLoads > 0;
  const htmlAllowedRef = useRef(htmlAllowed);
  htmlAllowedRef.current = htmlAllowed;
  const sceneKey = `${htmlAllowed}-${htmlLoads}`;
  const sceneKeyRef = useRef(sceneKey);
  if (sceneKeyRef.current !== sceneKey) {
    sceneKeyRef.current = sceneKey;
    sceneLoadedRef.current = false; // the remounted Excalidraw reports its loaded scene again
  }

  // Excalidraw has no imperative focus API; focusing the canvas container is
  // enough for keyboard shortcuts (delete/arrow keys/zoom) to work.
  usePanelActivationFocus(
    panelApi,
    useCallback(() => {
      const el = containerRef.current?.querySelector<HTMLElement>(".excalidraw__canvas");
      (el ?? containerRef.current)?.focus();
    }, []),
  );

  const onCloseRef = useRef(onClose);
  const onCreateNewRef = useRef(onCreateNew);
  onCloseRef.current = onClose;
  onCreateNewRef.current = onCreateNew;

  const {
    editorKey,
    diskContent,
    editorFileState,
    isDeleted,
    saveRefused,
    discardEdits,
    recreateFile,
    cacheKey,
    isError,
    saveNow,
    handleAcceptDisk: hookAcceptDisk,
    handleKeepMine,
    handleChange: hookHandleChange,
    isProgrammaticRef,
    getSerializedContentRef,
  } = useDiskSyncedContent<ExcalidrawData>({
    filePath,
    deserialize: deserializeExcalidraw,
    contentCache: drawingContentCache,
  });

  // Set getSerializedContent — reads from cache and serializes
  const cacheKeyRef = useRef(cacheKey);
  cacheKeyRef.current = cacheKey;
  getSerializedContentRef.current = () => {
    const cached = drawingContentCache.get(cacheKeyRef.current);
    return cached ? serializeExcalidraw(cached) : null;
  };

  // Initial data: prefer cache for instant mount, fall back to disk
  const initialData = drawingContentCache.get(cacheKey) ?? diskContent;

  // Seed version ref so the disk-sync effect doesn't re-apply the content Excalidraw is still
  // loading; the first onChange replaces it with the version of the scene actually loaded.
  if (!sceneLoadedRef.current && lastVersionRef.current === 0 && initialData) {
    lastVersionRef.current = sceneVersion(initialData.elements);
  }

  // Conflict resolution: accept disk version
  const handleAcceptDisk = useCallback(() => {
    const data = hookAcceptDisk();
    if (!data) return;
    isProgrammaticRef.current = true;
    try {
      lastVersionRef.current = applyScene(excalidrawApiRef, data, htmlAllowedRef.current);
    } finally {
      isProgrammaticRef.current = false;
    }
  }, [hookAcceptDisk, isProgrammaticRef]);

  const handleChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      if (drawingTeardownActive) return;
      setHasHeldHtml(elements.some((el) => !el.isDeleted && isHtmlHeld(el)));
      if (isProgrammaticRef.current) return;
      const version = sceneVersion(elements);
      // The first change after mount is Excalidraw reporting the scene it loaded, not an edit.
      // Loading fills in missing fractional indices and bumps those elements' versions, so a
      // drawing without indices would otherwise be rewritten on open. Take it as the baseline.
      if (!sceneLoadedRef.current) {
        sceneLoadedRef.current = true;
        lastVersionRef.current = version;
        return;
      }
      if (version !== lastVersionRef.current) {
        lastVersionRef.current = version;
        hookHandleChange({ elements: restoreHtml(elements), appState, files });
      }
    },
    [hookHandleChange, isProgrammaticRef],
  );

  // Fix SVGLayer offset
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateViewBox = () => {
      const svg = container.querySelector<SVGSVGElement>(".SVGLayer svg");
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      svg.setAttribute("viewBox", `${rect.left} ${rect.top} ${rect.width} ${rect.height}`);
    };

    updateViewBox();
    const ro = new ResizeObserver(updateViewBox);
    ro.observe(container);
    window.addEventListener("resize", updateViewBox);
    const mo = new MutationObserver(updateViewBox);
    mo.observe(container, { childList: true, subtree: true });
    const interval = setInterval(updateViewBox, 500);

    return () => {
      ro.disconnect();
      mo.disconnect();
      window.removeEventListener("resize", updateViewBox);
      clearInterval(interval);
    };
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    function handleKeyDown(e: KeyboardEvent) {
      // Cmd+N and Cmd+W are handled by the global keybinding system (useKeybindings).
      if (e.metaKey && e.key === "s") {
        e.preventDefault();
        e.stopPropagation();
        saveNow();
      }
    }

    container.addEventListener("keydown", handleKeyDown, true);
    return () => container.removeEventListener("keydown", handleKeyDown, true);
  }, [saveNow]);

  // Sync external disk changes into the live editor when in clean state.
  // Dirty/saving/diverged states are handled by the conflict resolution flow.
  // Reads state live from the store (not the ref) because useEffect runs after paint,
  // and a keystroke between commit and effect can flip the state to "dirty" while the
  // render-time ref still reports "clean" — that would wipe the user's just-typed char.
  useEffect(() => {
    if (!diskContent || !excalidrawApiRef.current) return;
    if (useEditorStateStore.getState().files.get(editorKey)?.state !== "clean") return;

    const diskVersion = sceneVersion(diskContent.elements);
    if (diskVersion === lastVersionRef.current) return;

    isProgrammaticRef.current = true;
    try {
      drawingContentCache.set(cacheKeyRef.current, diskContent);
      lastVersionRef.current = applyScene(excalidrawApiRef, diskContent, htmlAllowedRef.current);
    } finally {
      isProgrammaticRef.current = false;
    }
  }, [diskContent, editorKey, isProgrammaticRef, filePath]);

  // A file deleted after it loaded keeps its editor (and the deleted banner) so the content can
  // be re-created; only a file that never loaded has nothing to show.
  if (isError && !initialData) {
    return (
      <div
        className="text-muted-foreground flex h-full items-center justify-center text-sm"
        style={{ backgroundColor: "var(--editor-surface)" }}
      >
        File not found
      </div>
    );
  }

  // Excalidraw mounts once trust is known, so a trusted repository's drawing opens with its HTML.
  if (!initialData || trustLoading) {
    return (
      <div
        className="text-muted-foreground flex h-full items-center justify-center text-sm"
        style={{ backgroundColor: "var(--editor-surface)" }}
      >
        <div className="flex items-center gap-2">
          <div className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
          Loading...
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className="flex h-full w-full flex-col"
      style={{ backgroundColor: "var(--editor-surface)" }}
    >
      {isDeleted && <DeletedFileBanner filePath={filePath} onRecreate={recreateFile} />}
      {saveRefused !== null && !isDeleted && editorFileState !== "diverged" && (
        <SaveRefusedBanner
          reason={saveRefused}
          onRetry={() => void saveNow()}
          onDiscard={() => void discardEdits(handleAcceptDisk)}
        />
      )}
      <MovedFileBanner movedFrom={movedFrom} filePath={filePath} panelApi={panelApi} />
      {editorFileState === "diverged" && (
        <ConflictBanner onAcceptDisk={handleAcceptDisk} onKeepMine={handleKeepMine} />
      )}
      {hasHeldHtml && (
        <EditorBanner
          tone="info"
          message="This drawing embeds HTML. It is not loaded until you trust the repository or load it here."
          actions={[{ label: "Load", onClick: () => setHtmlLoads((n) => n + 1) }]}
        />
      )}
      <div className="flex-1">
        <Suspense
          fallback={
            <div className="text-muted-foreground flex h-full items-center justify-center text-sm">
              <div className="flex items-center gap-2">
                <div className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent" />
                Loading drawing editor...
              </div>
            </div>
          }
        >
          <ExcalidrawWithMenu
            key={sceneKey}
            excalidrawAPI={(api) => {
              excalidrawApiRef.current = api;
            }}
            initialData={{
              elements: htmlAllowed ? initialData.elements : holdHtml(initialData.elements),
              appState: initialData.appState,
              files: initialData.files,
            }}
            onChange={handleChange}
            onLinkOpen={(element, event) =>
              openElementLink(excalidrawApiRef.current, element.link, event)
            }
            theme={darkMode ? "dark" : "light"}
          />
        </Suspense>
      </div>
    </div>
  );
}
