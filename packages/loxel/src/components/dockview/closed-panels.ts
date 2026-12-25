/**
 * What closing a center panel ends besides its tab: a terminal's shell, a page, an outside file's
 * watcher. Used by the center layout, and for a layout changed while its worktree is not shown.
 */
import type { DockviewApi } from "dockview-react";

import { sendTo } from "@/api/client";
import type { ServerId } from "@/api/worktree-ref";
import { frontendLog } from "@/lib/frontend-logger";
import {
  HOME_LAYOUT_KEY,
  type LayoutKey,
  layoutServer,
  layoutWorktree,
} from "@/store/active-worktree";
import { closeBrowserPage } from "@/store/browser-pages";
import { forgetClosedTabGroup } from "@/store/closed-tabs";
import { getCenterPanelDef } from "@/store/panel-config";
import { usePanelNotificationStore } from "@/store/panel-notifications";
import { getWorktreeToolsBar } from "@/store/worktree-tools-bar";

const uiLog = frontendLog.child("ui");

/**
 * End what the panels and groups removed from `api` hold, unless `isSwapping`: a layout swap removes
 * them too, and they come back with it. Returns a function that stops.
 */
export function releaseClosedPanels(
  api: DockviewApi,
  layoutKey: LayoutKey,
  isSwapping: () => boolean = () => false,
): () => void {
  const worktree = layoutWorktree(layoutKey);

  // A swap's groups come back with their ids when the layout is restored; these are gone for good.
  const groups = api.onDidRemoveGroup((group) => {
    if (!isSwapping()) forgetClosedTabGroup(worktree, group.id);
  });

  const panels = api.onDidRemovePanel((event) => {
    if (isSwapping()) return;

    // The layout's server holds its panels' terminals and watchers.
    const server = layoutServer(layoutKey);
    const removedDef = getCenterPanelDef(event.id);
    if (removedDef) {
      uiLog.info("Panel removed", { panelType: removedDef.type, panelId: event.id });
    }

    if (removedDef?.type === "terminal") {
      const terminalId = (event.params as { terminalId?: string })?.terminalId;
      if (terminalId) endTerminal(server, terminalId);
      // Home's terminals are in no tools bar.
      if (layoutKey !== HOME_LAYOUT_KEY) {
        getWorktreeToolsBar(worktree).getState().removeTerminal(event.id);
      }
    }

    if (removedDef?.type === "browser") {
      usePanelNotificationStore.getState().unregisterPanel(server, event.id);
      closeBrowserPage(event.id);
    }

    // Notify server when the last panel showing an external file closes, so its watcher can
    // be cleaned up. Only files outside the worktree are sent; a file still shown by another
    // panel (an editor tab and a compare panel can show the same one) stays watched.
    if (worktree) {
      const others = api.panels.filter((p) => p.id !== event.id);
      const stillShown = new Set(others.flatMap((p) => panelFilePaths(p.params)));
      for (const filePath of panelFilePaths(event.params)) {
        if (filePath.startsWith(worktree.path + "/") || stillShown.has(filePath)) continue;
        sendTo(server, { type: "close_external_file", worktreePath: worktree.path, filePath });
      }
    }
  });

  return () => {
    groups.dispose();
    panels.dispose();
  };
}

/** End a terminal whose tab closed, or was never created. */
export function endTerminal(server: ServerId, terminalId: string): void {
  sendTo(server, { type: "terminal_destroy", id: terminalId });
  usePanelNotificationStore.getState().unregisterPanel(server, terminalId);
}

/** Files a center panel shows, from its params: `filePath` for editors, both sides for a comparison. */
function panelFilePaths(params: unknown): string[] {
  if (typeof params !== "object" || params === null) return [];
  const { filePath, oldPath, newPath } = params as Record<string, unknown>;
  return [filePath, oldPath, newPath].filter((p): p is string => typeof p === "string");
}
