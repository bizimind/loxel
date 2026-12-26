import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import type { PanelOpenOptions } from "@/api/panel-placement-model";
import {
  type ServerId,
  type WorktreeRef,
  worktreeRef,
  sameOptionalWorktreeRef,
} from "@/api/worktree-ref";
import type {
  InboxOpenMessage,
  OpenFilePanel,
  OpenRequestMessage,
  OpenTerminalPanel,
} from "@/api/ws-protocol";
import { inOrder, openInLayout } from "@/components/dockview/change-center-layout";
import { showToast } from "@/components/ui/toast";
import { queryKeys } from "@/queries/query-keys";
import { getQueryScope } from "@/queries/use-scope";
import { queryClient } from "@/query-client";
import { layoutKeyOf } from "@/store/active-worktree";
import {
  type ListedProject,
  deriveProject,
  projectRef,
  useProjectStore,
  whenProjectsLoaded,
} from "@/store/projects";
import { showPanel, showPanelAfterLayoutRestore } from "@/store/tools-bar";
import { getCurrentWorktreeUI, getWorktreeUI } from "@/store/worktree-ui";
import { deriveOwningWorktree, useWorktreeStore } from "@/store/worktrees";

import { releasePanelFocus } from "./focus-hold";
import { frontendLog } from "./frontend-logger";
import type { FileLocation } from "./open-file";
import { dispatchOpenFile, filePanelType } from "./open-file";
import {
  type CenterLayout,
  type CreateBrowserOptions,
  createBrowser,
  createTerminal,
  openFileBacked,
} from "./panel-creators";

const log = frontendLog.child("files");

/**
 * Queue an open, so the targets of one command keep their order. If it fails, show a toast and
 * resolve to false; the next ones still run.
 */
function openInOrder(open: () => Promise<boolean>): Promise<boolean> {
  return inOrder(open).catch((err: unknown) => {
    log.error("Failed to open", { error: err instanceof Error ? err : undefined });
    showToast(err instanceof Error ? err.message : "Failed to open");
    return false;
  });
}

/**
 * The projects `server` lists. A path an open names is on the server it came from, so only its
 * projects can hold it: another server may hold the same path.
 */
function projectsOf(server: ServerId): ListedProject[] {
  return useProjectStore.getState().projects.filter((project) => project.server === server);
}

/** The worktree of `server` holding `path`, if one in this window's lists does. */
function owningWorktree(server: ServerId, path: string): WorktreeRef | null {
  const owner = deriveOwningWorktree(
    path,
    projectsOf(server),
    useWorktreeStore.getState().byProject,
  );
  return owner === null ? null : worktreeRef(server, owner);
}

/** The active worktree if it is on `server`, the one whose Others an outside path opens in. */
function activeWorktreeOn(server: ServerId): WorktreeRef | null {
  const { activeWorktree } = useWorktreeStore.getState();
  return activeWorktree?.server === server ? activeWorktree : null;
}

/** The open inbox requests this window received, by id, and whether each one opened. */
const inboxOpens = new Map<string, boolean>();

/**
 * Open a request from `server`'s open inbox and tell the server once the tab is added. If it can't
 * be opened here, the server keeps it for another window.
 *
 * The server resends requests after a reconnect. Those are not opened twice, only confirmed again.
 */
export async function openFromInbox(
  server: ServerId,
  inboxId: string,
  message: InboxOpenMessage,
): Promise<void> {
  if (!inboxOpens.has(inboxId)) {
    inboxOpens.set(inboxId, false);
    inboxOpens.set(inboxId, await openRequest(server, message));
  }
  if (inboxOpens.get(inboxId)) api.sendTo(server, { type: "inbox_open_done", inboxId });
}

/** Open what `POST /api/open` on `server` sent. Resolves to false if it could not be opened. */
export function openRequest(server: ServerId, message: OpenRequestMessage): Promise<boolean> {
  switch (message.type) {
    case "open_file":
      return openFile(server, message.data);
    case "open_folder":
      return openFolder(server, message.data.path);
    case "open_terminal":
      return openTerminal(server, message.data);
    case "open_url":
      return openUrl(server, message.wtPath, message.data);
    default: {
      const _exhaustive: never = message;
      throw new Error(`Unknown open request: ${String(_exhaustive)}`);
    }
  }
}

/**
 * Show a folder of `server` in the project files panel. A folder inside a worktree is revealed in
 * that worktree, switching to it if needed; any other folder is opened in the active worktree's
 * Others section, if that worktree is on `server`.
 */
export function openFolder(server: ServerId, rawPath: string): Promise<boolean> {
  return openInOrder(async () => {
    await revealFolder(server, rawPath);
    return true;
  });
}

async function revealFolder(server: ServerId, rawPath: string): Promise<void> {
  await whenProjectsLoaded();
  const path = rawPath.replace(/(.)\/+$/, "$1");
  const { switchWorktree } = useWorktreeStore.getState();
  const activeWorktree = activeWorktreeOn(server);

  const owner = owningWorktree(server, path);
  if (owner) {
    if (sameOptionalWorktreeRef(owner, activeWorktree)) {
      showPanel("projectFiles");
    } else {
      await switchWorktree(owner);
      showPanelAfterLayoutRestore("projectFiles");
    }
    // The switch sets the active worktree synchronously, so this targets the owner's store.
    getCurrentWorktreeUI().getState().setPendingReveal({ path, expand: true });
    return;
  }

  const project = deriveProject(path, projectsOf(server));
  if (project) {
    showToast(`${path} is inside ${project.name} but not in any of its worktrees`);
    return;
  }
  if (!activeWorktree) {
    showToast("Open a project before opening other folders");
    return;
  }
  const { activeProject } = getQueryScope();

  try {
    await api.addExternalFolder(activeWorktree, path);
  } catch (err) {
    log.error("Failed to open folder", { error: err instanceof Error ? err : undefined, path });
    showToast(err instanceof Error ? err.message : "Failed to open folder");
    return;
  }
  await queryClient.invalidateQueries({
    queryKey: queryKeys.externalFiles(activeProject, activeWorktree),
  });
  showPanel("projectFiles");
  getWorktreeUI(activeWorktree).getState().setPendingReveal({ path, expand: true });
}

/**
 * Open a file of `server` sent from outside the window (`loxel <file>`, Finder), in the worktree
 * named by `worktreePath` if any. Otherwise a file inside a worktree of `server` opens in that
 * worktree, switching to it if needed, and any other file in the active worktree's Others section
 * if that is on `server`. `placement` is resolved in that worktree's layout.
 */
export function openFile(
  server: ServerId,
  { filePath: path, worktreePath, ...options }: OpenFilePanel,
): Promise<boolean> {
  return openInOrder(async () => {
    await whenProjectsLoaded();
    if (worktreePath) await refreshIfUnlisted(server, worktreePath);

    const target =
      (worktreePath ? worktreeRef(server, worktreePath) : null) ??
      owningWorktree(server, path) ??
      activeWorktreeOn(server);
    if (!target) {
      showToast("Open a project before opening other files");
      return false;
    }
    await openFileIn(target, path, options);
    return true;
  });
}

/**
 * Open a terminal sent from outside the window (`loxel terminal`, the quickstart's command field).
 * `server` has already started its shell and picked its worktree, or Home (null); the panel goes
 * there, switching to the worktree if the open has focus.
 */
export function openTerminal(server: ServerId, terminal: OpenTerminalPanel): Promise<boolean> {
  return openInOrder(async () => {
    await whenProjectsLoaded();
    const { worktreePath } = terminal;
    if (worktreePath) await refreshIfUnlisted(server, worktreePath);
    const target = worktreePath ? worktreeRef(server, worktreePath) : null;
    await openInWorktree(target, terminal.focus, (layout) => createTerminal(terminal, layout));
    return true;
  });
}

/**
 * Open a page sent from outside the window in a browser panel: of `server`'s `worktreePath`
 * (`loxel <url>`), switching to it if the open has focus, or, for a link opened with Loxel as the
 * browser (no worktree), of the active worktree, else of Home. `incognito` opens an incognito tab.
 * With `control`, the tab's page loads at once, shown or not.
 */
export function openUrl(
  server: ServerId,
  worktreePath: string | null,
  { url, ...options }: { url: string } & CreateBrowserOptions,
): Promise<boolean> {
  return openInOrder(async () => {
    await whenProjectsLoaded();
    if (worktreePath) await refreshIfUnlisted(server, worktreePath);
    const target = worktreePath
      ? worktreeRef(server, worktreePath)
      : useWorktreeStore.getState().activeWorktree;
    await openInWorktree(target, options.focus, (layout) => createBrowser(url, options, layout));
    return true;
  });
}

/**
 * Make sure a worktree the server named is in the store: one created moments ago (`wt add` from a
 * shell) may not be listed yet, so its project's worktrees are refreshed. The server vouched for
 * the worktree, so a failed refresh does not stop the open.
 */
async function refreshIfUnlisted(server: ServerId, worktreePath: string): Promise<void> {
  const { refreshProjectWorktrees } = useWorktreeStore.getState();
  if (owningWorktree(server, worktreePath)?.path === worktreePath) return;
  const project = deriveProject(worktreePath, projectsOf(server));
  if (!project) return;
  await refreshProjectWorktrees(projectRef(project)).catch((err: unknown) => {
    log.warn("Could not refresh a project's worktrees", {
      error: err instanceof Error ? err : undefined,
      project: project.path,
    });
  });
}

/** Switch the window to a worktree a server named, if it shows another. */
export async function showWorktree(target: WorktreeRef): Promise<void> {
  await whenProjectsLoaded();
  await refreshIfUnlisted(target.server, target.path);
  const { activeWorktree, switchWorktree } = useWorktreeStore.getState();
  if (!sameOptionalWorktreeRef(target, activeWorktree)) await switchWorktree(target);
}

/**
 * Add a tab to `target`'s layout with `open`. A null target is Home. The window switches to the
 * worktree unless `focus` is false.
 */
async function openInWorktree(
  target: WorktreeRef | null,
  focus: boolean | undefined,
  open: (layout: CenterLayout) => void,
): Promise<void> {
  if (focus !== false) {
    // Opened for the user to type in, whatever was shown without focus before.
    releasePanelFocus();
    const { activeWorktree, switchWorktree } = useWorktreeStore.getState();
    if (target !== null && !sameOptionalWorktreeRef(target, activeWorktree)) {
      await switchWorktree(target);
    }
  }
  await openInLayout(layoutKeyOf(target), open);
}

function openFileIn(
  target: WorktreeRef,
  path: string,
  { location, ...options }: PanelOpenOptions & { location?: FileLocation },
): Promise<void> {
  return openInWorktree(target, options.focus, (layout) => {
    openFileBacked(filePanelType(path), path, { ...options, params: location }, layout);
  });
}

/**
 * Open a path of `server` whose type is unknown (e.g. a terminal link): folders go to
 * {@link openFolder}, files to their editor. Missing paths still open an editor, which reports the
 * error. A file opens in the worktree on screen when that is on `server`; in Home, which shows no
 * worktree's files, or with another server's worktree on screen, it opens in the worktree holding
 * it, switching there.
 */
export async function openPath(
  server: ServerId,
  path: string,
  location?: FileLocation,
): Promise<void> {
  const info = await api.getPathInfo(server, path).catch(() => null);
  if (info?.isDir) {
    await openFolder(server, info.path);
    return;
  }
  const filePath = info?.path ?? path;
  if (useWorktreeStore.getState().activeWorktree?.server === server) {
    dispatchOpenFile(filePath, location);
    return;
  }
  await openFileInItsWorktree(server, filePath, location);
}

/**
 * A file link followed where the screen shows none of `server`'s worktrees: in Home, one of Home's
 * own drafts opens there; any other file opens in the worktree holding it, switching there.
 */
function openFileInItsWorktree(
  server: ServerId,
  path: string,
  location: FileLocation | undefined,
): Promise<boolean> {
  return openInOrder(async () => {
    await whenProjectsLoaded();
    // Home's drafts are kept on the window's server.
    const { homeDraftsDir } = useProjectStore.getState();
    const inHome = useWorktreeStore.getState().activeWorktree === null;
    if (
      inHome &&
      server === localServerId() &&
      homeDraftsDir &&
      path.startsWith(homeDraftsDir + "/")
    ) {
      dispatchOpenFile(path, location);
      return true;
    }
    const projects = projectsOf(server);
    const owner = owningWorktree(server, path);
    if (owner) {
      await openFileIn(owner, path, { location });
      return true;
    }
    const project = deriveProject(path, projects);
    if (project) showToast(`${path} is inside ${project.name} but not in any of its worktrees`);
    else if (projects.length > 0) showToast(`${path} is in none of your projects`);
    else showToast("Open a project before opening other files");
    return false;
  });
}
