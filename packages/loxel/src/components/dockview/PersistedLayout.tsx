import type { DockviewApi, IDockviewReactProps, SerializedDockview } from "dockview-react";
import { DockviewReact } from "dockview-react";
import { useCallback, useEffect, useRef, useState } from "react";

import * as api from "@/api/client";
import { CENTER_LAYOUT_SCOPE } from "@/lib/layout-key-schema";
import { type LayoutKey, layoutServer, layoutStorageKey } from "@/store/active-worktree";

import { dropUnregisteredPanels } from "./drop-unregistered-panels";
import { withGroupIds } from "./group-ids";
import { layoutSnapshot } from "./layout-snapshot";
import {
  type LayoutSource,
  LayoutWriter,
  fetchStoredLayout,
  forgetIfRemoved,
  layoutSessionRow,
  parseVersionedLayout,
  persistsOnRestore,
  sharedLayoutCache,
  storedOnWindowServer,
} from "./layout-storage";
import { LayoutServerContext } from "./panel-context";

export interface PersistedLayoutProps extends Omit<IDockviewReactProps, "onReady"> {
  /** Storage scope (see layout-storage.ts), e.g. "center". */
  storagePrefix: string;
  /**
   * The layout shown, a worktree's or Home's, stored on its server under `layoutStorageKey`. Fixed
   * for the component's life: to show another, mount another (key the component by it).
   */
  layoutKey: LayoutKey;
  /** Bump to invalidate all saved layouts for this prefix. */
  layoutVersion: number;
  /** Populate dockview when no saved layout exists. */
  createDefaultLayout: (api: DockviewApi) => void;
  /** One-time setup after initial load — register event handlers, sync state. */
  onApiReady?: (api: DockviewApi) => void;
  /** Called once the layout is restored or created. */
  onLayoutRestored?: (api: DockviewApi) => void;
  /** Called on each layout change. */
  onLayoutChange?: (api: DockviewApi) => void;
  /** Expose the DockviewApi to the parent. */
  apiRef?: React.MutableRefObject<DockviewApi | null>;
}

function parseLayout(
  raw: string,
  prefix: string,
  key: LayoutKey,
  version: number,
): SerializedDockview | null {
  // A row of this prefix and version holds what this component serialized.
  const data = parseVersionedLayout(raw, version) as SerializedDockview | null;
  if (!data) return null;
  if (prefix !== CENTER_LAYOUT_SCOPE) return data;
  // Older layouts can hold floating groups, which the editor area no longer has
  const docked = { ...data, floatingGroups: undefined, popoutGroups: undefined };
  // Only the editor area's groups are named outside their layout.
  return withGroupIds(docked, layoutStorageKey(key));
}

/**
 * The layout this window would show for `key` now, without showing it: the one it last had, else the
 * one it would restore, or null when it would start from the default. With `useCanonical`, a later
 * window also gets the layout a closed window left.
 */
export async function savedLayout(
  prefix: string,
  key: LayoutKey,
  version: number,
  useCanonical?: boolean,
): Promise<SerializedDockview | null> {
  const cache = sharedLayoutCache<SerializedDockview>(prefix);
  const cached = cache.get(key);
  if (cached) return cached;
  const fetched = await fetchStoredLayout(
    prefix,
    key,
    (raw) => parseLayout(raw, prefix, key, version),
    useCanonical,
  );
  // Shown or changed while it was being fetched.
  return cache.get(key) ?? fetched;
}

/**
 * Replace the layout {@link savedLayout} gives for `key`, which must not be shown: a mounted layout
 * saves over it.
 */
export function replaceSavedLayout(
  prefix: string,
  key: LayoutKey,
  version: number,
  data: SerializedDockview,
): void {
  sharedLayoutCache<SerializedDockview>(prefix).set(key, data);
  if (!storedOnWindowServer(key)) return;
  api.putStore(layoutSessionRow(prefix, key), JSON.stringify({ version, data })).catch(() => {
    // Server unreachable: the cache has it, and the layout is saved again when it is next changed.
  });
}

export function PersistedLayoutComponent({
  storagePrefix,
  layoutKey,
  layoutVersion,
  createDefaultLayout,
  onApiReady,
  onLayoutRestored,
  onLayoutChange,
  apiRef: externalApiRef,
  components,
  tabComponents,
  ...dockviewProps
}: PersistedLayoutProps) {
  const internalApiRef = useRef<DockviewApi | null>(null);
  const cacheRef = useRef(sharedLayoutCache<SerializedDockview>(storagePrefix));
  // A layout already shown in this window renders at once, without waiting for the server.
  const initialLayoutRef = useRef<SerializedDockview | null>(
    cacheRef.current.get(layoutKey) ?? null,
  );
  const initialSourceRef = useRef<LayoutSource>(initialLayoutRef.current ? "cache" : "default");
  // Last serialized form we wrote (or settled on) for the active key — skips
  // no-op saves from synthetic onDidLayoutChange events fired during restore.
  const lastSavedRef = useRef<string>("");
  // The layout this instance shows, the one it mounted with.
  const keyRef = useRef(layoutKey);
  // Each PersistedLayoutComponent owns its writer, holding its pending debounced writes.
  const writerRef = useRef<LayoutWriter | null>(null);
  writerRef.current ??= new LayoutWriter(storagePrefix);
  const [hydrated, setHydrated] = useState(() => initialLayoutRef.current !== null);

  // Stable refs for callbacks to avoid stale closures
  const onLayoutRestoredRef = useRef(onLayoutRestored);
  onLayoutRestoredRef.current = onLayoutRestored;
  const onLayoutChangeRef = useRef(onLayoutChange);
  onLayoutChangeRef.current = onLayoutChange;
  const createDefaultRef = useRef(createDefaultLayout);
  createDefaultRef.current = createDefaultLayout;

  const flushPendingSave = useCallback(() => writerRef.current?.flush(), []);
  const flushPendingSaveOnUnload = useCallback(() => writerRef.current?.flushOnUnload(), []);
  const queueSave = useCallback(
    (key: LayoutKey, snapshot: string) => writerRef.current?.queue(key, snapshot),
    [],
  );

  // pagehide is the most reliable "page is going away" signal in both browsers
  // and Electron renderers — fires for navigation, reload, and window close.
  useEffect(() => {
    const handler = () => flushPendingSaveOnUnload();
    window.addEventListener("pagehide", handler);
    return () => window.removeEventListener("pagehide", handler);
  }, [flushPendingSaveOnUnload]);

  // Unmounted with the page still up (a worktree switch, going to or leaving Home): write the last
  // change now, so the layout mounted next for this key reads it rather than the one before. A
  // removed worktree's layout is forgotten, so a worktree later created there starts fresh.
  useEffect(
    () => () => {
      flushPendingSave();
      forgetIfRemoved(cacheRef.current, keyRef.current);
    },
    [flushPendingSave],
  );

  // Hydrate the initial layout before mounting DockviewReact so onReady can restore synchronously.
  useEffect(() => {
    if (initialLayoutRef.current) return;
    let cancelled = false;
    (async () => {
      const layout = await fetchStoredLayout(storagePrefix, keyRef.current, (raw) =>
        parseLayout(raw, storagePrefix, keyRef.current, layoutVersion),
      );
      if (cancelled) return;
      initialLayoutRef.current =
        layout && dropUnregisteredPanels(layout, { components, tabComponents });
      if (layout) initialSourceRef.current = "server";
      setHydrated(true);
    })();
    return () => {
      cancelled = true;
    };
    // The layout key is fixed for the component's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * After restoring or creating a layout, record the snapshot and (when appropriate)
   * persist it to this window's session. We persist whenever the layout came from
   * the server OR is the default of the first-and-only window — both cases mean the
   * window's "starting state" is meaningful and should survive promote-on-close.
   * Additional (non-first) windows that get a default layout don't persist until
   * the user actually modifies something, so they can't clobber canonical. A layout
   * from the window's cache is never written: it is already in the session row.
   */
  const settleAfterRestore = useCallback(
    (dvApi: DockviewApi, key: LayoutKey, source: LayoutSource) => {
      const data = layoutSnapshot(dvApi);
      const snapshot = JSON.stringify({ version: layoutVersion, data });
      lastSavedRef.current = snapshot;
      const persist = persistsOnRestore(source);
      // An unsaved default is not cached, so that a tab opened there later starts from the layout
      // a closed window left instead of from an empty one.
      if (persist || source === "cache") cacheRef.current.set(key, data);
      if (persist) writerRef.current?.writeNow(key, snapshot);
    },
    [layoutVersion],
  );

  const onReady = useCallback(
    (event: { api: DockviewApi }) => {
      const { api: dvApi } = event;
      internalApiRef.current = dvApi;
      if (externalApiRef) externalApiRef.current = dvApi;

      if (initialLayoutRef.current) {
        dvApi.fromJSON(initialLayoutRef.current);
      } else {
        createDefaultRef.current(dvApi);
      }

      onApiReady?.(dvApi);
      onLayoutRestoredRef.current?.(dvApi);
      settleAfterRestore(dvApi, keyRef.current, initialSourceRef.current);

      dvApi.onDidLayoutChange(() => {
        const data = layoutSnapshot(dvApi);
        const snapshot = JSON.stringify({ version: layoutVersion, data });
        if (snapshot === lastSavedRef.current) return;
        lastSavedRef.current = snapshot;
        cacheRef.current.set(keyRef.current, data);
        queueSave(keyRef.current, snapshot);
        onLayoutChangeRef.current?.(dvApi);
      });
    },
    // onApiReady is intentionally captured once — its event handlers shouldn't be re-registered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layoutVersion, queueSave, settleAfterRestore],
  );

  if (!hydrated) return null;

  return (
    <LayoutServerContext.Provider value={layoutServer(keyRef.current)}>
      <DockviewReact
        {...dockviewProps}
        components={components}
        tabComponents={tabComponents}
        onReady={onReady}
      />
    </LayoutServerContext.Provider>
  );
}
