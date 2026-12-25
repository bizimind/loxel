/**
 * Follows the links to a worktree or tab that main hands over: those of browser panel pages
 * (`browser-loxel-links.ts`) and those from other apps (`os-loxel-links.ts`).
 */
import { useEffect } from "react";

import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import { type ServerId, worktreeRef } from "@/api/worktree-ref";
import { showToast } from "@/components/ui/toast";
import { type LoxelLink, loxelLinkSchema } from "@/loxel-link";
import { whenProjectsLoaded } from "@/store/projects";
import { listedWorktrees } from "@/store/worktrees";

import { holdPanelFocus, releasePanelFocus } from "./focus-hold";
import { frontendLog } from "./frontend-logger";
import { opensFinished, showWorktree } from "./open-path";
import { goToTab, inOrder } from "./tabs-command";

const log = frontendLog.child("ui");

/** Where a link was followed: in a browser panel's page, or in another app. */
type LinkSource = "page" | "os";

function follow(value: unknown, from: LinkSource): void {
  const link = loxelLinkSchema.safeParse(value);
  if (!link.success) {
    log.warn("Ignoring malformed Loxel link", { error: link.error.message });
    return;
  }
  showLinked(link.data, from).catch((err: unknown) => {
    log.error("Could not follow a link", { error: err instanceof Error ? err : undefined });
    showToast("Could not follow that link");
  });
}

/** Mounted once per window. */
export function useLoxelLinks(): void {
  useEffect(() => {
    const offPage = window.electronAPI?.onFollowLoxelLink((link) => follow(link, "page"));
    const offOS = window.electronAPI?.onOSLoxelLink((link) => {
      // Even when there is nothing to follow: Loxel is in front of a user who may be typing.
      holdPanelFocus();
      if (link !== null) follow(link, "os");
    });
    return () => {
      offPage?.();
      offOS?.();
    };
  }, []);
}

/**
 * The path of `server`'s worktree with `wt-id` `id` in this window's lists. They lack one created a
 * moment ago, and the root checkouts of regular repos.
 */
function listedWorktree(server: ServerId, id: string): string | undefined {
  const listed = listedWorktrees().find(
    ({ ref, entry }) => ref.server === server && entry.wtId === id,
  );
  return listed?.ref.path;
}

/**
 * Go to what a link names: its worktree, switching to it if needed, and its tab there. Nothing is
 * opened. A worktree the window's server has none of leaves the window where it is; a tab that is
 * gone leaves it on the worktree. Both say so. What a page's link shows gets the keyboard, as when
 * the user picks it. What another app's shows doesn't: any site or app can send one, and Loxel comes
 * to the front while the user may be typing.
 */
export function showLinked(
  { worktreeId, tabId }: LoxelLink,
  from: LinkSource = "page",
): Promise<void> {
  const holdKeyboard = from === "os";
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
      if (holdKeyboard) holdPanelFocus();
      else releasePanelFocus();
      await showWorktree(target);
    } else if ((await goToTab(target, tabId, { holdKeyboard })) === "gone") {
      showToast("That link's tab is no longer open.", "info");
    }
  });
}
