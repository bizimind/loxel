/**
 * CenterHost — hosts the nested center dockview inside the outer dockview.
 *
 * The outer dockview manages sidebar zones (left/bottom/right) and the center host.
 * This component renders a second PersistedLayoutComponent for center panels
 * (editors, terminals, etc.) with their own persistence and tab management. Home, shown with no
 * worktree active, renders the same center layout on its own, without the outer dockview.
 */
import type { DockviewApi, IDockviewPanelProps } from "dockview-react";
import { useCallback, useEffect, useRef } from "react";

import { withDrawingCachePreserved } from "@/components/excalidraw-editor/ExcalidrawEditor";
import { restoreLayoutWhenAnotherGroupActivates } from "@/lib/center-maximize";
import { focusAreaProps } from "@/lib/focus-targets";
import { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";
import { dispatchPendingOpen } from "@/lib/open-path";
import {
  activeLayoutKey,
  HOME_LAYOUT_KEY,
  type LayoutKey,
  layoutWorktree,
} from "@/store/active-worktree";
import { getCenterApi, setCenterApi } from "@/store/tools-bar";
import { getWorktreeUI } from "@/store/worktree-ui";

import { CenterWatermark } from "./center-watermark";
import { releaseClosedPanels } from "./closed-panels";
import { syncTerminalsFromLayout } from "./default-layout";
import { newGroupId } from "./group-ids";
import { MaximizedGroupActions } from "./maximized-group-actions";
import { centerComponents, centerTabComponents, homeComponents, homeTabComponents } from "./panels";
import {
  PersistedLayoutComponent,
  type PersistedLayoutProps,
  isOuterSwapping,
} from "./PersistedLayout";

/**
 * The active worktree's editor area, in the outer dockview's `centerHost` panel, keyed by the
 * worktree it mounted for. A worktree switch remounts it (the outer swap removes its panel), so it
 * keeps that key: following the new active worktree would swap the outgoing center to the new
 * worktree's layout while the outer swap removes it, and the center API would name that layout
 * meanwhile. Leaving for Home unmounts the outer dockview.
 */
export function CenterHostComponent(_props: IDockviewPanelProps) {
  const mountedKeyRef = useRef(activeLayoutKey());
  return (
    <CenterLayout
      layoutKey={mountedKeyRef.current}
      components={centerComponents}
      tabComponents={centerTabComponents}
    />
  );
}

/** Home's editor area: the panels that need no worktree, in a layout of its own. */
export function HomeCenter() {
  return (
    <CenterLayout
      layoutKey={HOME_LAYOUT_KEY}
      components={homeComponents}
      tabComponents={homeTabComponents}
    />
  );
}

function CenterLayout({
  layoutKey,
  components,
  tabComponents,
}: {
  layoutKey: LayoutKey;
  components: PersistedLayoutProps["components"];
  tabComponents: PersistedLayoutProps["tabComponents"];
}) {
  // The layout this instance belongs to: the one shown at mount.
  const layoutKeyRef = useRef(layoutKey);
  const centerApiRef = useRef<DockviewApi | null>(null);
  const swappingRef = useRef(false);

  // Clear stale centerApi on unmount so no callers operate on a disposed API
  useEffect(() => {
    return () => setCenterApi(null);
  }, []);

  const handleApiReady = useCallback((api: DockviewApi) => {
    setCenterApi(api, layoutKeyRef.current);

    // Populate terminal instances from restored layout
    syncTerminals(api, layoutKeyRef.current);

    restoreLayoutWhenAnotherGroupActivates(api);

    // Not during layout swaps — both the center's own swap (worktree switch
    // changes layoutKey) and the outer swap (unmounts CenterHost entirely).
    releaseClosedPanels(api, layoutKeyRef.current, () => swappingRef.current || isOuterSwapping());

    // Open panels queued for this worktree while its editor area was being swapped in or had not
    // mounted yet (see openInWorktree). Deferred so only the instance that stays
    // mounted takes them — React StrictMode mounts the layout twice in dev — and left queued if
    // the worktree was switched away again meanwhile, for the next center mounted for it.
    queueMicrotask(() => {
      const key = layoutKeyRef.current;
      if (getCenterApi() !== api || activeLayoutKey() !== key) return;
      for (const open of getWorktreeUI(layoutWorktree(key)).getState().takePendingOpens()) {
        dispatchPendingOpen(open);
      }
    });
  }, []);

  const handleLayoutRestored = useCallback((api: DockviewApi) => {
    syncTerminals(api, layoutKeyRef.current);
  }, []);

  const handleClear = useCallback((api: DockviewApi) => {
    withDrawingCachePreserved(() => api.clear());
  }, []);

  return (
    <div className="h-full" {...focusAreaProps("center")}>
      <PersistedLayoutComponent
        className="dockview-theme-abyss h-full"
        storagePrefix={CENTER_LAYOUT_SCOPE}
        layoutKey={layoutKey}
        layoutVersion={CENTER_LAYOUT_VERSION}
        groupIdGenerator={newGroupId}
        createDefaultLayout={() => {}}
        onApiReady={handleApiReady}
        onLayoutRestored={handleLayoutRestored}
        performClear={handleClear}
        components={components}
        tabComponents={tabComponents}
        watermarkComponent={CenterWatermark}
        rightHeaderActionsComponent={MaximizedGroupActions}
        scrollbars="native"
        apiRef={centerApiRef}
        swappingRef={swappingRef}
      />
    </div>
  );
}

/** Rebuild the worktree's terminal bookkeeping from its layout. Home's terminals are in no tools bar. */
function syncTerminals(api: DockviewApi, layoutKey: LayoutKey): void {
  if (layoutKey !== HOME_LAYOUT_KEY) syncTerminalsFromLayout(api);
}
