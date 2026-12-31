/**
 * The editor area: a dockview of center panels (editors, terminals, etc.) with their own
 * persistence and tab management, between the tool zones (ZoneLayout). Home, shown with no
 * worktree active, renders the same center layout on its own, without zones.
 */
import type { DockviewApi, IDockviewHeaderActionsProps, IDockviewPanel } from "dockview-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { preserveDrawingCacheThroughTeardown } from "@/components/excalidraw-editor/ExcalidrawEditor";
import { restoreLayoutWhenAnotherGroupActivates } from "@/lib/center-maximize";
import { FOCUS_AREA_ATTR, focusAreaProps } from "@/lib/focus-targets";
import { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";
import { requestPanelFocus } from "@/lib/panel-focus";
import { activeLayoutKey, HOME_LAYOUT_KEY, type LayoutKey } from "@/store/active-worktree";
import { clearCenterApi, setCenterApi } from "@/store/tools-bar";

import { ActiveTabIndicator } from "./active-tab-indicator";
import { CenterWatermark } from "./center-watermark";
import { releaseClosedPanels } from "./closed-panels";
import { newGroupId } from "./group-ids";
import { animateLayoutChanges } from "./layout-change-animation";
import { MaximizedGroupActions } from "./maximized-group-actions";
import { NewTabMenu } from "./new-tab-menu";
import { PanelContentLayer } from "./panel-content-layer";
import { centerComponents, centerTabComponents, homeComponents, homeTabComponents } from "./panels";
import { PersistedLayoutComponent, type PersistedLayoutProps } from "./PersistedLayout";
import { useWindowDragHeaders } from "./window-drag-headers";

/**
 * The active worktree's editor area, keyed by the worktree it mounted for. App remounts it on a
 * worktree switch (keyed by the layout), so it keeps that key: every instance shows one worktree's
 * layout, and the center API never names a layout it is swapping out.
 */
export function WorktreeCenter() {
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

/** Whether `pressed`, a tab under the pointer's press, is another tab of `panel`'s group. */
function isOtherTabOfGroup(panel: IDockviewPanel, pressed: Element | null): boolean {
  return (
    pressed !== null &&
    panel.group.element.contains(pressed) &&
    !pressed.contains(panel.view.tab.element)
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
  const containerRef = useRef<HTMLDivElement>(null);
  /** The tab the pointer was just pressed on, until the next frame. */
  const pressedTabRef = useRef<Element | null>(null);
  const notePressedTab = useCallback((e: React.PointerEvent) => {
    pressedTabRef.current = (e.target as Element).closest(".dv-tab");
    requestAnimationFrame(() => (pressedTabRef.current = null));
  }, []);
  const [api, setApi] = useState<DockviewApi | null>(null);
  useWindowDragHeaders(api, containerRef);

  // The center API is this layout's for as long as it is mounted: registered again whenever its
  // effects re-run (React's StrictMode, a hot reload in development, which runs this cleanup without
  // dockview reporting the layout ready again), and cleared on unmount so no callers operate on a
  // disposed one, unless the next layout's has replaced it already. `handleApiReady` registers it
  // at once too, for what it queues for the layout.
  useEffect(() => {
    if (!api) return;
    setCenterApi(api, layoutKeyRef.current);
    return () => clearCenterApi(api);
  }, [api]);

  // Panels moving and opening in new splits glide to where they land
  useEffect(() => (api ? animateLayoutChanges(api) : undefined), [api]);

  // A layout effect's cleanup runs as the unmount begins, before the drawings in it are torn down.
  useLayoutEffect(() => preserveDrawingCacheThroughTeardown, []);

  const handleApiReady = useCallback((api: DockviewApi) => {
    setCenterApi(api, layoutKeyRef.current);
    setApi(api);

    // Activating a panel (a tab click, a new panel, closing the active tab, moving it) asks for
    // keyboard focus in it. The restore before this ran asked for none.
    const requestFocus = (panel: IDockviewPanel | undefined) => {
      if (panel) requestPanelFocus(panel.id, panel.view.content.element);
    };
    api.onDidActivePanelChange(({ panel }) => {
      if (!panel || !isOtherTabOfGroup(panel, pressedTabRef.current)) return requestFocus(panel);
      // A press on a tab activates its group first, with the tab it was showing, and the pressed tab
      // in the next frame, if the press switches to it (not on its close button). Focus given to
      // this panel meanwhile could undo that: a browser page activates its own panel as it takes
      // focus.
      requestAnimationFrame(() => {
        if (panel === api.activePanel) requestFocus(panel);
      });
    });
    api.onDidMovePanel(({ panel }) => {
      if (panel === api.activePanel) requestFocus(panel);
    });
    // A layout mounted while focus has nowhere to be (a worktree switch dropped it with the
    // previous layout, or left it on the worktree row clicked) hands it to its active panel.
    if (focusIsUnclaimed()) requestFocus(api.activePanel);

    restoreLayoutWhenAnotherGroupActivates(api);

    // Unmounting the layout (a worktree switch) removes nothing: dockview's dispose fires no
    // removals, so these are groups and panels closed for good.
    releaseClosedPanels(api, layoutKeyRef.current);
  }, []);

  return (
    <div
      ref={containerRef}
      className="h-full"
      onPointerDownCapture={notePressedTab}
      {...focusAreaProps("center")}
    >
      <PanelContentLayer>
        <PersistedLayoutComponent
          className="dockview-theme-abyss card-dockview h-full"
          storagePrefix={CENTER_LAYOUT_SCOPE}
          layoutKey={layoutKey}
          layoutVersion={CENTER_LAYOUT_VERSION}
          groupIdGenerator={newGroupId}
          createDefaultLayout={() => {}}
          onApiReady={handleApiReady}
          components={components}
          tabComponents={tabComponents}
          watermarkComponent={CenterWatermark}
          leftHeaderActionsComponent={GroupLeftActions}
          rightHeaderActionsComponent={MaximizedGroupActions}
          scrollbars="native"
          // Panels don't float over the layout (Shift-dragging a tab row would float its group)
          disableFloatingGroups
        />
      </PanelContentLayer>
    </div>
  );
}

/** Right after a group's tabs: its active-tab underline, and the + that opens a new tab. */
function GroupLeftActions(props: IDockviewHeaderActionsProps) {
  return (
    <>
      <ActiveTabIndicator {...props} />
      <NewTabMenu group={props.group} />
    </>
  );
}

/**
 * Whether keyboard focus is nowhere the user put it in a panel: on the page itself, or on the
 * worktree sidebar's entry for the switch that mounted this layout.
 */
function focusIsUnclaimed(): boolean {
  const active = document.activeElement;
  if (!active || active === document.body) return true;
  return active.closest(`[${FOCUS_AREA_ATTR}="worktrees"]`) !== null;
}
