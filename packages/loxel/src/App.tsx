import type { DockviewApi } from "dockview-react";
import { useEffect, useRef } from "react";

import "dockview-react/dist/styles/dockview.css";
import { CloseTabsDialogHost } from "@/components/dockview/close-tabs-dialog";
import { useLoxelLinks } from "@/lib/loxel-link-navigation";

import { BrowserPagePool } from "./components/browser/BrowserPagePool";
import { CommandPaletteModal } from "./components/command-palette/CommandPaletteModal";
import { HomeCenter } from "./components/dockview/CenterHost";
import { LAYOUT_VERSION, createDefaultLayout } from "./components/dockview/default-layout";
import {
  onOuterLayoutChange,
  onOuterLayoutRestored,
  onOuterSwapAbandoned,
  performOuterClear,
  setupOuterDockview,
} from "./components/dockview/outer-dockview-setup";
import { outerComponents } from "./components/dockview/panels";
import { PersistedLayoutComponent } from "./components/dockview/PersistedLayout";
import { FileSearchModal } from "./components/file-search/FileSearchModal";
import { StatusBar } from "./components/panels/StatusBar";
import { TopBar } from "./components/panels/TopBar";
import { AddProjectWizard } from "./components/projects/AddProjectWizard";
import { ResourceMonitorDialog } from "./components/resource-monitor/ResourceMonitorDialog";
import { SearchModal } from "./components/search/SearchModal";
import { SchemaConsentPrompt } from "./components/settings/SchemaConsentPrompt";
import { SettingsModal } from "./components/settings/SettingsModal";
import { Sidebar } from "./components/sidebar/Sidebar";
import { SymbolSearchModal } from "./components/symbol-search/SymbolSearchModal";
import { AgentTerminalPrompt } from "./components/terminal/AgentTerminalPrompt";
import { QuitQuestionHost } from "./components/terminal/QuitQuestionHost";
import { LeftToolsBar } from "./components/tools-bar/LeftToolsBar";
import { RightToolsBar } from "./components/tools-bar/RightToolsBar";
import { ConfirmDialogHost } from "./components/ui/confirm-dialog-host";
import { ToastContainer } from "./components/ui/toast";
import { useDiffSource } from "./hooks/useDiffSource";
import { useFontSettingsSync } from "./hooks/useFontSettingsSync";
import { useKeybindings } from "./hooks/useKeybindings";
import { useLoxelEventListeners } from "./hooks/useLoxelEventListeners";
import { useThemeSync } from "./hooks/useThemeSync";
import { useWindowPresence } from "./hooks/useWindowPresence";
import { useWsSubscription } from "./hooks/useWsSubscription";
import { useShownWorktree } from "./queries/use-scope";
import { useUpdateStatusBridge } from "./queries/use-update-status";
import { useWsBridge } from "./queries/ws-bridge";
import { layoutKeyOf } from "./store/active-worktree";
import { useProjectStore } from "./store/projects";
import { useWorktreeToolsBar } from "./store/worktree-tools-bar";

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

  const activeWorktree = useWorktreeStore((s) => s.activeWorktree);
  const shownWorktree = useShownWorktree();
  const activeLeftPanel = useWorktreeToolsBar((s) => s.activeLeftPanel);
  const activeBottomPanel = useWorktreeToolsBar((s) => s.activeBottomPanel);
  const activeRightPanel = useWorktreeToolsBar((s) => s.activeRightPanel);
  const apiRef = useRef<DockviewApi | null>(null);

  // Sync active panels in dockview when tools bar state changes
  useEffect(() => {
    const api = apiRef.current;
    if (!api) return;
    if (activeLeftPanel) api.getPanel(activeLeftPanel)?.api.setActive();
    if (activeBottomPanel) api.getPanel(activeBottomPanel)?.api.setActive();
    if (activeRightPanel) api.getPanel(activeRightPanel)?.api.setActive();
  }, [activeLeftPanel, activeBottomPanel, activeRightPanel]);

  // Fetch initial data on mount
  useEffect(() => {
    useProjectStore.getState().fetchProjects();
  }, []);

  // WS subscription lifecycle
  useWsSubscription(activeWorktree);
  useWindowPresence();
  useLoxelLinks();

  return (
    <div className="flex h-screen flex-col overflow-hidden">
      <TopBar />
      {shownWorktree === undefined ? (
        // Waiting for the project list before showing a restored worktree.
        <div className="flex-1" />
      ) : shownWorktree !== null ? (
        <>
          <div className="flex flex-1 overflow-hidden">
            <Sidebar />
            <LeftToolsBar />
            <div className="flex-1 overflow-hidden">
              <PersistedLayoutComponent
                className="dockview-theme-abyss h-full"
                storagePrefix="outer"
                layoutKey={layoutKeyOf(shownWorktree)}
                layoutVersion={LAYOUT_VERSION}
                createDefaultLayout={createDefaultLayout}
                onApiReady={setupOuterDockview}
                onLayoutRestored={onOuterLayoutRestored}
                onLayoutChange={onOuterLayoutChange}
                performClear={performOuterClear}
                onSwapAbandoned={onOuterSwapAbandoned}
                apiRef={apiRef}
                components={outerComponents}
                scrollbars="native"
              />
            </div>
            <RightToolsBar />
          </div>
          <StatusBar />
        </>
      ) : (
        // Home: no worktree active, so only the editor area, with panels that need no worktree
        <div className="flex flex-1 overflow-hidden">
          <Sidebar />
          <div className="flex-1 overflow-hidden">
            <HomeCenter />
          </div>
        </div>
      )}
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
