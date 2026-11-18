import "dockview-react/dist/styles/dockview.css";
import { useEffect } from "react";

import { CloseTabsDialogHost } from "@/components/dockview/close-tabs-dialog";
import { useLoxelLinks } from "@/lib/loxel-link-navigation";

import { AppPanelColumn } from "./components/app-panels/AppPanelColumn";
import { AppScope } from "./components/app-panels/AppScope";
import { BrowserPagePool } from "./components/browser/BrowserPagePool";
import { CommandPaletteModal } from "./components/command-palette/CommandPaletteModal";
import { HomeCenter, WorktreeCenter } from "./components/dockview/CenterHost";
import { FileSearchModal } from "./components/file-search/FileSearchModal";
import { StatusBar, StatusBarRow } from "./components/panels/StatusBar";
import { ScreenshotTrafficLights, WindowCap } from "./components/panels/WindowCap";
import { AddProjectWizard } from "./components/projects/AddProjectWizard";
import { ResourceMonitorDialog } from "./components/resource-monitor/ResourceMonitorDialog";
import { SearchModal } from "./components/search/SearchModal";
import { SchemaConsentPrompt } from "./components/settings/SchemaConsentPrompt";
import { SettingsModal } from "./components/settings/SettingsModal";
import { Sidebar } from "./components/sidebar/Sidebar";
import { SidebarToggle } from "./components/sidebar/SidebarToggle";
import { SymbolSearchModal } from "./components/symbol-search/SymbolSearchModal";
import { AgentTerminalPrompt } from "./components/terminal/AgentTerminalPrompt";
import { QuitQuestionHost } from "./components/terminal/QuitQuestionHost";
import { RightToolsBar } from "./components/tools-bar/RightToolsBar";
import { SidePanelsNotch } from "./components/tools-bar/SidePanelsNotch";
import { ConfirmDialogHost } from "./components/ui/confirm-dialog-host";
import { ToastContainer } from "./components/ui/toast";
import { ZoneLayout } from "./components/zones/ZoneLayout";
import { useDiffSource } from "./hooks/useDiffSource";
import { useFontSettingsSync } from "./hooks/useFontSettingsSync";
import { useKeybindings } from "./hooks/useKeybindings";
import { useLoxelEventListeners } from "./hooks/useLoxelEventListeners";
import { useThemeSync } from "./hooks/useThemeSync";
import { useTitleRowSync } from "./hooks/useWindowControls";
import { useWindowFocusedAttribute } from "./hooks/useWindowFocused";
import { useWindowPresence } from "./hooks/useWindowPresence";
import { useWsSubscription } from "./hooks/useWsSubscription";
import { trackFocusAreas } from "./lib/focus-navigation";
import { useShownWorktree } from "./queries/use-scope";
import { useUpdateStatusBridge } from "./queries/use-update-status";
import { useWsBridge } from "./queries/ws-bridge";
import { layoutKeyOf } from "./store/active-worktree";
import { useProjectStore } from "./store/projects";

import "./styles/dockview-theme.css";
import "./styles/worktree-tree.css";
import { useWorktreeStore } from "./store/worktrees";

export default function App() {
  useWsBridge();
  useUpdateStatusBridge();
  useDiffSource();
  useKeybindings();
  useLoxelEventListeners();
  useThemeSync();
  useFontSettingsSync();
  useTitleRowSync();
  useWindowFocusedAttribute();

  const activeWorktree = useWorktreeStore((s) => s.activeWorktree);
  const shownWorktree = useShownWorktree();

  // Fetch initial data on mount
  useEffect(() => {
    useProjectStore.getState().fetchProjects();
  }, []);

  // Where keyboard navigation is when focus is on nothing marked (a menu, the page itself)
  useEffect(() => trackFocusAreas(), []);

  // WS subscription lifecycle
  useWsSubscription(activeWorktree);
  useWindowPresence();
  useLoxelLinks();

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <div className="flex flex-1 overflow-hidden">
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {shownWorktree === undefined ? (
            // Waiting for the project list before showing a restored worktree: still a title row to
            // drag the window by, and the app-wide buttons (the connection's state above all).
            <div className="flex-1">
              <WindowCap />
            </div>
          ) : shownWorktree !== null ? (
            <>
              <div className="flex flex-1 overflow-hidden">
                <Sidebar />
                {/* The app panels (Settings, notifications, Resource Monitor) are the app's, outside
                  the worktree's zones, so a worktree switch keeps them */}
                <AppScope side="left">
                  <AppPanelColumn side="left" />
                </AppScope>
                <div className="relative flex-1 overflow-hidden">
                  {/* One set of zones and editor area per worktree: a switch mounts the next one's */}
                  <ZoneLayout
                    key={layoutKeyOf(shownWorktree)}
                    layoutKey={layoutKeyOf(shownWorktree)}
                  >
                    <WorktreeCenter />
                  </ZoneLayout>
                  <SidePanelsNotch />
                </div>
              </div>
              <StatusBar />
            </>
          ) : (
            // Home: no worktree active, so only the editor area, with panels that need no worktree
            <>
              <div className="flex flex-1 overflow-hidden">
                <Sidebar />
                <div className="flex-1 overflow-hidden">
                  <HomeCenter />
                </div>
              </div>
              {/* The status bar's row, empty (nothing in Home has a status), so the cards end where
                they do in a worktree */}
              <StatusBarRow />
            </>
          )}
        </div>
        {/* The app-wide right side, over the window's full height, the status bar ending at it; the
          same one in Home and every worktree */}
        <AppScope side="right">
          {shownWorktree !== undefined && <AppPanelColumn side="right" />}
          <RightToolsBar />
        </AppScope>
      </div>
      {/* Fixed in the title row. After the layouts: Electron applies drag regions in document order,
          so a control over one (the caps, the top tab rows) only takes clicks when it comes later. */}
      <SidebarToggle />
      <ScreenshotTrafficLights />
      {/* After the layouts, so its pages stack over their slots there. */}
      <BrowserPagePool />
      <AddProjectWizard />
      <SettingsModal />
      <ResourceMonitorDialog />
      <SearchModal />
      <FileSearchModal />
      <CommandPaletteModal />
      <SymbolSearchModal />
      <ToastContainer />
      <SchemaConsentPrompt />
      <AgentTerminalPrompt />
      <ConfirmDialogHost />
      <CloseTabsDialogHost />
      <QuitQuestionHost />
    </div>
  );
}
