/** Follows the links to a worktree or tab that main hands over (`browser-loxel-links.ts`). */
import { useEffect } from "react";

import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import { type ServerId, formatWorktreeRef, worktreeRef } from "@/api/worktree-ref";
import { showToast } from "@/components/ui/toast";
import { type LoxelLink, loxelLinkSchema } from "@/loxel-link";
import { projectRef, useProjectStore, whenProjectsLoaded } from "@/store/projects";
import { useWorktreeStore } from "@/store/worktrees";

import { releasePanelFocus } from "./focus-hold";
import { frontendLog } from "./frontend-logger";
import { opensFinished, showWorktree } from "./open-path";
import { goToTab, inOrder } from "./tabs-command";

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
 * The path of `server`'s worktree with `wt-id` `id` in this window's lists. They lack one created a
 * moment ago, and the root checkouts of regular repos.
 */
function listedWorktree(server: ServerId, id: string): string | undefined {
  const { byProject } = useWorktreeStore.getState();
  return useProjectStore
    .getState()
    .projects.filter((project) => project.server === server)
    .flatMap((project) => byProject[formatWorktreeRef(projectRef(project))]?.worktrees ?? [])
    .find((worktree) => worktree.wtId === id)?.path;
}

/**
 * Go to what a link names: its worktree, switching to it if needed, and its tab there. Nothing is
 * opened. A worktree the window's server has none of leaves the window where it is; a tab that is
 * gone leaves it on the worktree. Both say so.
 */
export function showLinked({ worktreeId, tabId }: LoxelLink): Promise<void> {
  return inOrder(async () => {
    // A tab opened just before the link was followed is there to show.
    await opensFinished();
    await whenProjectsLoaded();
    const server = localServerId();
    // The server runs git in every project to find it, which takes a while.
    const path =
      listedWorktree(server, worktreeId) ?? (await api.findWorktree(server, worktreeId)).path;
    if (path === null) {
      showToast("That link's worktree isn't in Loxel. It may have been removed.", "info");
      return;
    }
    const target = worktreeRef(server, path);
    if (tabId === null) {
      releasePanelFocus();
      await showWorktree(target);
    } else if ((await goToTab(target, tabId)) === "gone") {
      showToast("That link's tab is no longer open.", "info");
    }
  });
}
