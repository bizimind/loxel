import type { LocalDb } from "@bizimind/localdb-sdk";
import type { ServerWebSocket } from "bun";

import type { LspName } from "@/api/log-entry-model";
import type { DirEntry } from "@/api/project-files-model";
import type { ScreenSubscription } from "@/api/screen-protocol";
import { isWithin } from "@/lib/project-file-helpers";

import type { DetachedFilesService } from "./detached-files-service";
import type { ExternalFilesService } from "./external-files-service";
import type { ExternalFoldersService, FileTree } from "./external-folders-service";
import type { FileOperationsHistory, FileOperationsService } from "./file-operations-service";
import type { FileWatcher } from "./file-watcher";
import type { NodeModulesChanges } from "./node-modules-changes";
import type { ProjectFilesService } from "./project-files-service";
import type { RegisteredWorktrees } from "./registered-worktrees";
import type { ReviewDb } from "./review-db";
import type { RunningLanguageServer } from "./stdio-lsp-manager";
import type { TerminalSink } from "./terminal-fanout";
import type { WorktreeStatusTracker } from "./worktree-status-tracker";

/** Lightweight, always-running state per registered project. */
export interface ProjectState {
  cwd: string;
  isBare: boolean;
  watcher: FileWatcher;
  reviewDb: ReviewDb;
  localDb: LocalDb;
  authorName: string | null;
  /** Absolute path to the directory holding this repo's worktrees (`.worktrees`). */
  worktreesDir: string;
  /** Cached dirty status of every worktree, pushed as `worktree_status_changed`. */
  worktreeStatuses: WorktreeStatusTracker;
  /** The worktrees seen registered, to tell a removal from a move on a `worktrees` event. */
  registeredWorktrees: RegisteredWorktrees;
}

/**
 * The project that owns `targetPath`: the one whose cwd or worktrees directory contains it,
 * longest matching prefix winning. The worktrees dir matters because `WT_DIR` (or a symlinked
 * `.worktrees`) can place a project's worktrees outside its cwd.
 */
export function findOwningProject<T extends Pick<ProjectState, "cwd" | "worktreesDir">>(
  projects: Iterable<T>,
  targetPath: string,
): T | undefined {
  let best: { project: T; prefix: string } | undefined;
  for (const project of projects) {
    for (const prefix of [project.cwd, project.worktreesDir]) {
      if (!isWithin(targetPath, prefix)) continue;
      if (!best || prefix.length > best.prefix.length) best = { project, prefix };
    }
  }
  return best?.project;
}

/**
 * Why `folder` cannot be opened in an Others section, or null when it can. Folders inside a
 * project belong to its worktrees; folders containing one would watch and list it twice; the
 * filesystem root and the home folder are too large to watch recursively.
 */
export function externalFolderConflict(
  projects: readonly Pick<ProjectState, "cwd" | "worktreesDir">[],
  folder: string,
  homeDir: string,
): string | null {
  if (folder === "/" || folder === homeDir) {
    return `${folder} is too large to open; open a folder inside it`;
  }
  const owner = findOwningProject(projects, folder);
  if (owner) return `${folder} belongs to the project at ${owner.cwd}`;
  for (const project of projects) {
    if ([project.cwd, project.worktreesDir].some((p) => isWithin(p, folder))) {
      return `${folder} contains the project at ${project.cwd}`;
    }
  }
  return null;
}

/**
 * Heavy per-worktree resources, created when a client subscribes and destroyed a grace period
 * (`config.worktreeGraceMs`) after the last subscriber left, unless one subscribes again first.
 * Removing the worktree or shutting down destroys them at once. Multiple worktrees can have
 * active resources simultaneously.
 */
export interface WorktreeResources {
  /** Key into the projects map (resolved git root). */
  projectPath: string;
  /** Watches a linked worktree's git dir for status events. Null for a regular repo's root. */
  worktreeWatcher: FileWatcher | null;
  filesService: ProjectFilesService;
  /** Reports dependency installs, which `filesService` ignores, to the language servers. */
  nodeModulesChanges: NodeModulesChanges;
  fileOpsService: FileOperationsService;
  detachedFilesService: DetachedFilesService;
  externalFilesService: ExternalFilesService;
  /** Folders outside every project, opened in this worktree's Others section. */
  externalFoldersService: ExternalFoldersService;
  /** Orders file-operation undo/redo across the worktree and its Others folders. */
  fileOpsHistory: FileOperationsHistory;
  /** Connected clients subscribing to this worktree's events. */
  subscribers: Set<ServerWebSocket<WsData>>;
  /** Keep the worktree's language toolchains resolved and watched (see `toolchain-statuses.ts`). */
  unsubscribeToolchainStatuses: Array<() => void>;
}

/** A worktree's Others section: its open folders, then its open external files. */
export function listOthers(resources: WorktreeResources): DirEntry[] {
  return [
    ...resources.externalFoldersService.list(),
    ...resources.externalFilesService.listFiles(),
  ];
}

/** The worktree's own file tree (its Others folders are trees too, see `ExternalFoldersService`). */
export function worktreeTree(wtPath: string, resources: WorktreeResources): FileTree {
  return {
    root: wtPath,
    filesService: resources.filesService,
    fileOpsService: resources.fileOpsService,
  };
}

/** Result of resolving an absolute file path to its owning worktree + service. */
export type ResolvedFilePath =
  | {
      /** A file in a tree: the worktree's own, or a folder in its Others section. */
      type: "tree";
      wtPath: string;
      resources: WorktreeResources;
      tree: FileTree;
      /** Relative to the tree root; empty only for an Others folder's root. */
      relativePath: string;
    }
  // A draft: of the worktree `wtPath` names, or of Home (`HOME_KEY`).
  | { type: "detached"; wtPath: string; service: DetachedFilesService; name: string }
  | { type: "external"; wtPath: string; resources: WorktreeResources; absolutePath: string };

/** Per-client tracking for cleanup on disconnect. */
export interface ClientState {
  /** The terminals this socket is attached to, by ID, with the sink each streams to. */
  terminals: Map<string, TerminalSink>;
  subscribedWorktrees: Set<string>;
  /** Open inbox requests sent to this window that it has not added yet. */
  inboxOpens: Set<string>;
  /** The window this socket belongs to (its terminals carry it as `LOXEL_WINDOW_ID`). */
  windowId?: string;
  /**
   * The worktree the window shows: the one it subscribed to last, set when the request arrives
   * (the subscription itself completes later) and cleared when it unsubscribes from it.
   */
  shownWorktree?: string;
}

/** A language-server manager rooted at a worktree, as `server.ts` drives it. */
export interface WorktreeLspServer {
  readonly name: LspName;
  createSession(ws: ServerWebSocket<unknown>, wtPath: string, freshServer?: boolean): void;
  destroySession(ws: ServerWebSocket<unknown>): void;
  handleMessage(ws: ServerWebSocket<unknown>, data: string): void;
  notifyWatchedFilesChanged(wtPath: string, paths: readonly string[]): void;
  notifyIgnoredPathChanged?(wtPath: string, relPath: string): void;
  /**
   * The worktree at `wtPath` is gone: delete what the server keeps for it outside the worktree. It
   * may run more than once for a path, and for one the server never served.
   */
  forgetWorktree?(wtPath: string): void;
  /** Stop the servers of `wtPath` kept for a new socket after theirs went: the worktree is gone. */
  stopWaitingSessions?(wtPath: string): void;
  /** The running server processes. Managers that only run a tool per check do not have this. */
  runningServers?(): RunningLanguageServer[];
  /** Restart the server of `worktreePath`, or every server if it is not given. */
  restartSessions?(reason: string, worktreePath?: string): void;
  /** May settle once its processes have exited; server shutdown waits for that. */
  destroy(): void | Promise<void>;
}

export interface WorktreeLspData {
  type: LspName;
  wtPath: string;
  manager: WorktreeLspServer;
  /** The client asked for a server started afresh, not one an earlier socket left running. */
  freshServer: boolean;
}

/** WS data tag for routing app vs language-server connections. */
export type WsData =
  | { type: "app" }
  /** A window's terminal renderer (screen-relay.ts). */
  | { type: "screens"; subscriptions: readonly ScreenSubscription[] }
  | { type: "yaml-lsp" }
  | WorktreeLspData;
