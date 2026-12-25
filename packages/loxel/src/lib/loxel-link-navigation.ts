/**
 * Follows the links to a worktree or tab that main hands over (`browser-loxel-links.ts`). They go
 * where `loxel tabs focus` does (`showTabs`), but never give what they show the keyboard: the user
 * may still be typing, and an agent's terminal must not get it.
 */
import type { DockviewApi } from "dockview-react";
import { useEffect } from "react";

import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import { sameOptionalWorktreeRef, worktreeRef } from "@/api/worktree-ref";
import { showToast } from "@/components/ui/toast";
import { type LoxelLink, loxelLinkSchema } from "@/loxel-link";
import { whenProjectsLoaded } from "@/store/projects";
import { useWorktreeStore } from "@/store/worktrees";

import { holdPanelFocus } from "./focus-hold";
import { frontendLog } from "./frontend-logger";
import { opensFinished, showWorktree } from "./open-path";
import { inOrder, showTabs } from "./tabs-command";

const log = frontendLog.child("ui");

/** Mounted once per window. */
export function useLoxelLinks(): void {
  useEffect(
    () =>
      window.electronAPI?.onFollowLoxelLink((value) => {
        const link = loxelLinkSchema.safeParse(value);
        if (!link.success) {
          log.warn("Ignoring malformed Loxel link", { error: link.error.message });
          return;
        }
        showLinked(link.data).catch((err: unknown) => {
          log.error("Could not follow a link", { error: err instanceof Error ? err : undefined });
          showToast("Could not follow that link");
        });
      }),
    [],
  );
}

/**
 * Show what a link names: its worktree, switching to it if needed, and its tab there. Nothing is
 * opened. A worktree the window's server has none of leaves the window where it is; a tab that is
 * gone leaves it on the worktree. Both say so.
 */
export function showLinked({ worktreeId, tabId }: LoxelLink): Promise<void> {
  return inOrder(async () => {
    // A tab opened just before the link was followed is there to show.
    await opensFinished();
    await whenProjectsLoaded();
    const server = localServerId();
    const { path } = await api.findWorktree(server, worktreeId);
    if (path === null) {
      showToast("That link's worktree isn't in Loxel. It may have been removed.", "info");
      return;
    }
    const target = worktreeRef(server, path);
    const fromHere = sameOptionalWorktreeRef(target, useWorktreeStore.getState().activeWorktree);
    // Before the switch: the panel its layout restores as active takes focus as it mounts.
    if (!fromHere) holdPanelFocus();
    if (tabId === null) return showWorktree(target);
    const center = await showTabs(target);
    if (center) showTab(center, tabId, fromHere);
  });
}

/**
 * Bring an open tab to the front of its group without giving it the keyboard. When the link to it
 * was followed in this layout and the active tab stays in sight, that one stays active, so a page
 * listing the tabs beside it keeps the user's focus.
 */
function showTab(center: DockviewApi, tabId: string, fromHere: boolean): void {
  const panel = center.getPanel(tabId);
  if (!panel) {
    showToast("That link's tab is no longer open.", "info");
    return;
  }
  const previous = center.activePanel;
  if (fromHere && previous === panel) return;
  const staysInSight = fromHere && previous !== undefined && previous.group !== panel.group;
  // Again after a switch: a click while the layout mounted ended the hold.
  if (!staysInSight) holdPanelFocus();
  panel.api.setActive();
  if (staysInSight) previous.api.setActive();
}
