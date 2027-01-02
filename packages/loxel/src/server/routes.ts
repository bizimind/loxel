import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync } from "node:fs";
import { realpath, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  assertCanTransformToBare,
  planAdd,
  planRemove,
  getWorktreeName,
  HOOK_INIT,
  listManagedWorktrees,
  detectRepoType,
  hasUncommittedChanges,
  getCurrentBranch,
  initBareRepo,
  transformToBare,
  ensureWorktreesDir,
  INIT_ACTION_ORDER,
  planInit,
  shellQuote,
  type AddPlan,
  type AddResult,
  type InitActionId,
  type InitResult,
  type ProgressHandler,
  type RemovePlan,
  type RemoveResult,
} from "@bizimind/wt/lib";

import {
  type AgentOrigin,
  AgentOriginSchema,
  AgentTerminalAnswerSchema,
  type AgentTerminalPolicy,
} from "@/api/agent-terminal-model";
import {
  browserControlAnswerSchema,
  browserControlRequestBodySchema,
} from "@/api/browser-control-model";
import type { DiffInfo } from "@/api/diff-model";
import type { EditorConfigResponse } from "@/api/editorconfig-model";
import type { FileOperationResult } from "@/api/file-operations-model";
import { HOME_KEY } from "@/api/home-model";
import { PromoteLayoutBodySchema } from "@/api/layout-promote-model";
import type { LogLevel } from "@/api/log-entry-model";
import { isLogCategory, LOG_LEVEL_PRIORITY } from "@/api/log-entry-model";
import { type ServerNotification, isPanelSource } from "@/api/notification-model";
import type { PanelOpenOptions, PanelPlacement } from "@/api/panel-placement-model";
import { parsePanelPlacement } from "@/api/panel-placement-model";
import type {
  BrowseEntry,
  DetectPathResult,
  ProjectsResponse,
  Project,
  ProjectSetupResult,
  RepoSetupPlan,
  ScanSuggestionsResult,
  WorkspaceSetup,
} from "@/api/project-model";
import type { RepoTrustDecision, RepoTrustListResponse } from "@/api/repo-trust-model";
import {
  EndProcessesBodySchema,
  type ResourceUsageAnswer,
  RestartLanguageServerBodySchema,
} from "@/api/resource-usage-model";
import { type RunningTerminals, SetTerminalFrozenBodySchema } from "@/api/running-terminals-model";
import type { SearchMatch } from "@/api/search-model";
import {
  type TabsCommand,
  TabsCommandBodySchema,
  type TabsCommandResult,
} from "@/api/tabs-command-model";
import type { WindowTabs, WorktreeTabs } from "@/api/tabs-model";
import { type ListedTab, ListWindowTabsBodySchema } from "@/api/window-tabs-model";
import type {
  NestedRemoval,
  NestedWorktreePlan,
  WorktreeRemovePlan,
  WorktreeRemoveResult,
} from "@/api/worktree-removal-model";
import type {
  BrowserControlRequestData,
  IncognitoUrlMessage,
  TerminalSpawnTarget,
  WsMessage,
} from "@/api/ws-protocol";
import { repoNameFromUrl } from "@/components/projects/wizard-detection";
import type { FormatOnSaveSettings, FormatterOverride } from "@/lib/formatting-model";
import { getMediaType } from "@/lib/media-extensions";
import { findTreeRoot, isWithin } from "@/lib/project-file-helpers";
import { classifySchemaGlob, schemaFilePatterns } from "@/lib/schema-glob";
import { isRemoteSchemaUrl } from "@/lib/schema-references";
import { formatLoxelLink } from "@/loxel-link";
import { isHttpUrl } from "@/url-utils";

import type { AgentTerminals, StoredAsk } from "./agent-terminals";
import type { BrowserControlRequests } from "./browser-control-requests";
import { config } from "./config";
import type { DetachedFilesService } from "./detached-files-service";
import { getDiagnostics } from "./diagnostics";
import { resolveEditorConfig } from "./editorconfig";
import { describeError } from "./error-message";
import type { FileTree } from "./external-folders-service";
import type { HistoryStep } from "./file-operations-service";
import { listFolderApps } from "./folder-apps";
import type { FormatResult } from "./format-service";
import * as git from "./git-commands";
import { LaunchServicesClient } from "./launch-services-client";
import { handleLocalDbRequest } from "./localdb-routes";
import { logger } from "./logger";
import { handleOpenInRequest, runOpenCommand } from "./open-in-routes";
import type { InboxMessage } from "./open-inbox";
import { SETTINGS_STORE_KEY, stripLegacyAgentSettings } from "./persisted-settings";
import * as projectStore from "./project-store";
import {
  childWorktreeOptions,
  titleMeta,
  findProjectWorktree,
  worktreeIdOf,
  listProjectWorktrees,
  nestedBelow,
  projectWorktreesResponse,
  updateWorktreeMeta,
  worktreeCommit,
  type ProjectWorktree,
  type WorktreeMetaUpdate,
} from "./project-worktrees";
import {
  forgetRepoTrust,
  getRepoTrustStatus,
  isRepoTrustStoreKey,
  listRepoTrust,
  setRepoTrustDecision,
  setRepoTrusted,
} from "./repo-trust";
import type { ResourceHistory } from "./resource-monitor/resource-history";
import type { ResourceMonitor } from "./resource-monitor/resource-monitor";
import { error, json } from "./response-helpers";
import { handleReviewRequest } from "./review-routes";
import type { SchemaConsent } from "./schema-consent";
import { serverIdentity } from "./server-identity";
import type { ProjectState, ResolvedFilePath, WorktreeResources } from "./server-state";
import { listOthers, worktreeTree } from "./server-state";
import { scanSetupSuggestions } from "./setup-suggestions";
import { buildSpawnEnv } from "./shell-env";
import { measureSpawn } from "./spawn-metrics";
import * as storeDb from "./store-db";
import { stress } from "./stress-detector";
import type { FreezeRefusal } from "./terminal-manager";
import { trackTool } from "./tool-runs";
import { toolchainStatusModules } from "./toolchain-statuses";
import { getCurrentVersion } from "./version";
import { fetchRemoteDefault, planWorktreeBase } from "./worktree-base";
import {
  addFirstWorktreeOfNewRepo,
  addWorktree,
  applyInitActions,
  cloneRepository,
  isCleanHookHeld,
  removeWorktree,
  runHeldInitHook,
} from "./worktree-hooks";
import { isLayoutRowOfMissingWorktree } from "./worktree-rows";
import { findWorkspacePackages } from "./worktree-utils";
import { worktreesChangedMessage } from "./ws-messages";

const wtLog = logger.child("worktrees");
/** The one `wt init` action Loxel applies: turning on worktree metadata, so worktrees can nest. */
const METADATA_ON_ACTION: InitActionId = "worktree-metadata-on";
const searchLog = logger.child("search");
const openInLog = logger.child("launch-services");
const terminalLog = logger.child("terminal");

const wtProgress: ProgressHandler = {
  log: (msg) => wtLog.info(msg),
  warn: (msg) => wtLog.warn(msg),
};

/** The window the user is working in: the one `sendToActiveWindow` delivers to. */
export interface ActiveWindow {
  windowId: string | null;
  /** The worktree the window shows; null while it is launching or has no project open. */
  worktreePath: string | null;
}

export interface RouteContext {
  broadcastToSubscribers: (wtPath: string, msg: WsMessage) => void;
  broadcastToProject: (projectPath: string, msg: WsMessage) => void;
  broadcastAll: (msg: WsMessage) => void;
  /**
   * Send to the window the user is working in: the window `windowId` names when it is connected,
   * else the most recently focused window. Returns false when no window is connected.
   */
  sendToActiveWindow: (windowId: string | null, msg: WsMessage) => boolean;
  /**
   * The window to change `wtPath`'s tabs in without showing it: the window in use (`windowId`'s, or
   * the focused one), unless only another window has tabs there. Null when no window is connected.
   */
  windowWithTabs: (wtPath: string, windowId: string | null) => string | null;
  /**
   * Send to every window subscribed to `wtPath`; the one the user is working in among them
   * (`windowId`'s, else the most recently focused) gets `primary` instead, and with a null `msg`
   * it is the only one sent anything. Returns false when no window shows the worktree.
   */
  sendToWorktreeWindows: (
    wtPath: string,
    windowId: string | null,
    msg: WsMessage | null,
    primary: WsMessage,
  ) => boolean;
  /** Why a folder cannot be opened in an Others section, or null when it can. */
  externalFolderConflict: (folder: string) => string | null;
  getProject: (cwd: string) => ProjectState | undefined;
  findProjectForPath: (path: string) => ProjectState | undefined;
  getWorktreeResources: (wtPath: string) => WorktreeResources | undefined;
  /** Pause filesystem delivery while a worktree directory is being removed. */
  suspendWorktreeWatchers: (wtPath: string) => Promise<() => Promise<void>>;
  /** Permanently tear down resources after the final removal broadcast. */
  completeWorktreeRemoval: (wtPath: string) => void;
  /**
   * Resolve an absolute file path to its owning worktree and service type. A folder can be open in
   * the Others section of several worktrees; `preferredWtPath` (the requester) wins then, so its
   * own file services — and the subscribers that see its write acknowledgements — are used.
   */
  resolveFilePath: (absolutePath: string, preferredWtPath?: string) => ResolvedFilePath | null;
  initializeProject: (repoPath: string) => Promise<{ project: ProjectState; worktrees: unknown[] }>;
  teardownProject: (cwd: string) => void;
  /** The server is shutting down: it still answers API requests while they drain, then exits. */
  isShuttingDown: () => boolean;
  /** Resolve a schema URL or file path (with caching). */
  resolveSchema: (urlOrPath: string, baseDir?: string) => Promise<unknown>;
  /** The user's decisions on schema URLs named by project files. */
  schemaConsent: SchemaConsent;
  /** Download what open files name or match, as far as they may be fetched. */
  ensureSchemas: (urls: readonly string[]) => Promise<void>;
  /** Update YAML LSP schema mappings (schema URL → globs) on all active sessions. */
  updateYamlSchemas: (schemaMap: Record<string, string[]>) => void;
  /** Update TOML LSP schema mappings (schema URL → globs) on all active sessions. */
  updateTomlSchemas: (schemaMap: Record<string, string[]>) => void;
  /** Format file content using the resolved formatter. */
  formatContent: (
    content: string,
    filePath: string,
    worktreePath: string | undefined,
    settings: FormatOnSaveSettings,
  ) => Promise<FormatResult>;
  /** Return detected formatters for a worktree. */
  getDetectedFormatters: (worktreePath: string) => { command: string; extensions: string[] }[];
  /** The window `sendToActiveWindow` delivers to, or null when no window is connected. */
  activeWindow: (windowId: string | null) => ActiveWindow | null;
  /** Drafts made in Home, which belong to no worktree; the drafts routes take `HOME_KEY` for them. */
  homeDrafts: DetachedFilesService;
  /**
   * Start a terminal's shell with no panel attached, typing `command` into it; the panel's first
   * attach binds to the running session. Resolves once the shell is running.
   */
  startTerminal: (
    target: Pick<TerminalSpawnTarget, "id" | "cwd" | "worktreePath" | "windowId"> & {
      command?: string;
    },
  ) => Promise<void>;
  /** The terminals the server runs; with `programs`, their foreground programs where known. */
  listTerminals: (options: { programs: boolean }) => Promise<RunningTerminals>;
  /** Freeze or resume a terminal. Returns why not, if it cannot be done. */
  setTerminalFrozen: (id: string, isFrozen: boolean) => FreezeRefusal | null;
  /** The Resource Monitor's data and actions. */
  resourceMonitor: Pick<ResourceMonitor, "end"> & {
    usage: () => Promise<ResourceUsageAnswer>;
    /** The tabs of a window in Home and in `worktrees`. None if the window is gone. */
    windowTabs: (windowId: string, worktrees: string[]) => Promise<ListedTab[]>;
    /**
     * Restart a language server. `worktreePath` is null for one that all worktrees share. Returns
     * false if there is no such server.
     */
    restartLanguageServer: (name: string, worktreePath: string | null) => boolean;
    history: Pick<ResourceHistory, "timeline" | "usage">;
  };
  /** The notifications the user has not dismissed, newest first. */
  notifications: () => readonly ServerNotification[];
  /**
   * Ask a window for its tabs in `wtPath` (`windowId`'s when it is connected, else the one in use
   * among those showing the worktree, else the one in use), and resolve to its answer, or to null
   * when no window is connected. Rejects when the window does not answer.
   */
  askWindowTabs: (
    wtPath: string,
    windowId: string | null,
  ) => Promise<{ windowId: string; answer: WindowTabs } | null>;
  /** Have the window `askWindowTabs` would ask change its tabs in `wtPath`; answers like it. */
  runTabsCommand: (
    wtPath: string,
    windowId: string | null,
    command: TabsCommand,
  ) => Promise<TabsCommandResult | null>;
  /**
   * Keep an open for the next window to connect, in the open inbox: `worktreePath` is where it
   * opens (null for Home, undefined for what the window shows). A window that connected since the
   * caller found none gets it at once (`sent`); a full inbox takes nothing (`full`).
   */
  queueForWindow: (
    message: InboxMessage,
    worktreePath: string | null | undefined,
  ) => "sent" | "queued" | "full";
  /** Drop the queued panel of a terminal whose shell failed to start. */
  dropQueuedTerminal: (terminalId: string) => void;
  /** The terminals agents asked for that wait for the user's answer, and where they always run. */
  agentTerminals: AgentTerminals;
  /** "When an Agent Starts a Terminal", read from the persisted settings on each call. */
  agentTerminalPolicy: () => AgentTerminalPolicy;
  /** The `loxel --browser-use` requests waiting for, or holding, the user's answer. */
  browserControl: BrowserControlRequests;
}

type RouteHandler = (req: Request, ctx: RouteContext) => Promise<Response> | Response;

// ---------------------------------------------------------------------------
// Param resolution helpers
// ---------------------------------------------------------------------------

/**
 * Try to resolve a file path, auto-registering it as an external file if the client
 * provided a worktree hint. This self-heals when in-memory registrations are lost
 * (e.g. after a server restart) but the client still has the file open.
 */
function resolveFilePathWithHint(
  ctx: RouteContext,
  filePath: string,
  worktreeHint: string | null | undefined,
  requireExists = true,
): ResolvedFilePath | null {
  const resolved = ctx.resolveFilePath(filePath, worktreeHint ?? undefined);
  if (resolved) return resolved;
  if (!worktreeHint) return null;
  const resources = ctx.getWorktreeResources(worktreeHint);
  if (!resources) return null;
  if (requireExists && !existsSync(filePath)) return null;
  resources.externalFilesService.addFile(filePath);
  return ctx.resolveFilePath(filePath, worktreeHint);
}

/** `resolveFilePathWithHint` for a read that leaves no trace: an unknown file is not added. */
function resolvePreviewPath(
  ctx: RouteContext,
  filePath: string,
  worktreeHint: string | null,
): ResolvedFilePath | null {
  const resolved = ctx.resolveFilePath(filePath, worktreeHint ?? undefined);
  if (resolved || !worktreeHint) return resolved;
  const resources = ctx.getWorktreeResources(worktreeHint);
  if (!resources) return null;
  return { type: "external", wtPath: worktreeHint, resources, absolutePath: filePath };
}

function resolveProjectFromReq(
  req: Request,
  ctx: RouteContext,
): { project: ProjectState; cwd: string } | Response {
  const url = new URL(req.url);
  const projectPath = url.searchParams.get("project");
  const wtPath = url.searchParams.get("wt");
  const lookupPath = projectPath ?? wtPath;
  if (!lookupPath) return error("Missing project or wt parameter", 400);
  const project = ctx.findProjectForPath(lookupPath);
  if (!project) return error("Project not found", 404);
  return { project, cwd: project.cwd };
}

function resolveWorktreeFromReq(
  req: Request,
  ctx: RouteContext,
): { project: ProjectState; cwd: string; wtPath: string } | Response {
  const url = new URL(req.url);
  const wtPath = url.searchParams.get("wt");
  if (!wtPath) return error("Missing wt parameter", 400);
  const project = ctx.findProjectForPath(wtPath);
  if (!project) return error("Project not found", 404);
  return { project, cwd: project.cwd, wtPath };
}

function resolveProjectFromBody(
  body: Record<string, unknown>,
  ctx: RouteContext,
  pathField = "worktreePath",
): { project: ProjectState; cwd: string; wtPath: string } | Response {
  const wtPath = body[pathField];
  if (typeof wtPath !== "string") return error(`Missing ${pathField} in body`, 400);
  const project = ctx.findProjectForPath(wtPath);
  if (!project) return error("Project not found", 404);
  return { project, cwd: project.cwd, wtPath };
}

// ---------------------------------------------------------------------------
// Body parsing helpers
// ---------------------------------------------------------------------------

async function parseBody(req: Request): Promise<Record<string, unknown>> {
  const body: unknown = await req.json();
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new Error("Request body must be a JSON object");
  }
  return body as Record<string, unknown>;
}

function requireStringArray(body: Record<string, unknown>, field: string): string[] {
  const value = body[field];
  if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) {
    throw new Error(`${field} must be a string array`);
  }
  return value;
}

function requireString(body: Record<string, unknown>, field: string): string {
  const value = body[field];
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string`);
  }
  return value;
}

/** Validate and narrow the formatting settings from the request body. */
function parseFormatOnSaveSettings(raw: unknown): FormatOnSaveSettings | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.enabled !== "boolean" || typeof obj.autoDetect !== "boolean") return undefined;
  if (!Array.isArray(obj.overrides)) return undefined;
  // Validate each override has the required string fields
  const overrides: FormatterOverride[] = [];
  for (const item of obj.overrides) {
    if (typeof item !== "object" || item === null) continue;
    const o = item as Record<string, unknown>;
    if (
      typeof o.id === "string" &&
      typeof o.extensions === "string" &&
      typeof o.command === "string" &&
      typeof o.args === "string"
    ) {
      overrides.push({ id: o.id, extensions: o.extensions, command: o.command, args: o.args });
    }
  }
  return {
    enabled: obj.enabled,
    formatOnAutoSave: obj.formatOnAutoSave === true,
    autoDetect: obj.autoDetect,
    overrides,
  };
}

// ---------------------------------------------------------------------------
// Log param parser
// ---------------------------------------------------------------------------

/** The branch list is a JSON array of names, so every name arrives whole whatever it holds. */
function parseBranchesParam(raw: string | null): string[] | null {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value;
  } catch {
    // Not JSON: refused below like any other malformed list.
  }
  return null;
}

function parseLogParams(url: URL) {
  const limit = parseInt(url.searchParams.get("limit") ?? "100", 10);
  const all = url.searchParams.get("all") === "true";
  const branches = parseBranchesParam(url.searchParams.get("branches"));
  const since = url.searchParams.get("since") ?? undefined;
  return { limit, all, branches, since };
}

const INVALID_BRANCHES = "branches must be a JSON array of strings";

// ---------------------------------------------------------------------------
// Project-scoped routes (derive project from ?project= or ?wt= params)
// ---------------------------------------------------------------------------

// GET /api/log
async function handleLog(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const url = new URL(req.url);
  const { limit, all, branches, since } = parseLogParams(url);
  if (!branches) return error(INVALID_BRANCHES);
  const commits = await git.getLog(resolved.cwd, { limit, all, branches, since });
  return json(commits);
}

// GET /api/graph — composite endpoint returning commits + refs in one response
async function handleGraph(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const url = new URL(req.url);
  const { limit, all, branches, since } = parseLogParams(url);
  if (!branches) return error(INVALID_BRANCHES);
  const [commits, refs] = await Promise.all([
    git.getLog(resolved.cwd, { limit, all, branches, since }),
    git.getRefs(resolved.cwd),
  ]);
  return json({ commits, refs });
}

// GET /api/branch-commits — commits for the current branch from merge-base to HEAD
async function handleBranchCommits(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveWorktreeFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const url = new URL(req.url);
  const limit = parseInt(url.searchParams.get("limit") ?? "100", 10);
  const data = await git.getBranchCommits(resolved.wtPath, { limit });
  return json(data);
}

// GET /api/status
async function handleStatus(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveWorktreeFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const status = await git.getStatus(resolved.wtPath);
  return json(status);
}

// GET /api/diff
async function handleDiff(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const staged = url.searchParams.get("staged") === "true";
  const commit = url.searchParams.get("commit");
  const range = url.searchParams.get("range");
  const worktree = url.searchParams.get("worktree");
  const base = url.searchParams.get("base") ?? undefined;

  // For worktree/commit/range diffs we need the project cwd
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;

  let diff: DiffInfo;
  if (worktree) {
    // Working tree diff: uncommitted changes
    diff = await git.getWorkingTreeDiff(resolved.cwd, worktree, base);
  } else if (commit) {
    diff = await git.getCommitDiff(resolved.cwd, commit);
  } else if (range) {
    diff = await git.getRangeDiff(resolved.cwd, range);
  } else if (staged) {
    // Staged diff needs worktree path
    const wtResolved = resolveWorktreeFromReq(req, ctx);
    if (wtResolved instanceof Response) return wtResolved;
    diff = await git.getStagedDiff(wtResolved.wtPath);
  } else {
    // Unstaged diff needs worktree path
    const wtResolved = resolveWorktreeFromReq(req, ctx);
    if (wtResolved instanceof Response) return wtResolved;
    diff = await git.getUnstagedDiff(wtResolved.wtPath);
  }

  return json(diff);
}

// GET /api/worktree-statuses
async function handleWorktreeStatuses(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  return json(await resolved.project.worktreeStatuses.get());
}

// GET /api/branches
async function handleBranches(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const branches = await git.getBranches(resolved.cwd);
  return json(branches);
}

// GET /api/branches/recent - Get branch names with recent activity
async function handleRecentBranches(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const url = new URL(req.url);
  const days = parseInt(url.searchParams.get("days") ?? "7", 10);
  if (isNaN(days) || days < 1 || days > 365) {
    return error("Invalid days parameter (must be 1-365)");
  }
  const branches = await git.getRecentBranchNames(resolved.cwd, days);
  return json(branches);
}

// GET /api/refs
async function handleRefs(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const refs = await git.getRefs(resolved.cwd);
  return json(refs);
}

// GET /api/file-lines - Get specific lines from a file at a ref
async function handleFileLines(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveProjectFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const url = new URL(req.url);
  const path = url.searchParams.get("path");
  const startLine = parseInt(url.searchParams.get("startLine") ?? "1", 10);
  const endLine = parseInt(url.searchParams.get("endLine") ?? "1", 10);
  const ref = url.searchParams.get("ref") ?? undefined;

  if (!path) {
    return error("Missing path parameter");
  }

  if (isNaN(startLine) || isNaN(endLine) || startLine < 1 || endLine < startLine) {
    return error("Invalid line range");
  }

  // Without a ref the lines are the diff's worktree's own, read from disk.
  const wt = url.searchParams.get("worktree") ?? url.searchParams.get("wt");
  if (!ref && wt) {
    const lines = await git.getWorkingTreeFileContent(resolved.cwd, wt, path);
    return json({ lines: lines.slice(startLine - 1, endLine) });
  }
  const lines = await git.getFileLines(resolved.cwd, path, startLine, endLine, ref);
  return json({ lines });
}

// GET /api/file-content - Get full file content at a ref or from worktree disk
/**
 * Read a resolved file for `GET /api/file-content`. A missing file (or a missing parent) is a
 * 404 with `code: "ENOENT"`, which editors use to mark their file as deleted; any other read
 * failure propagates as a server error so it is never mistaken for a deletion.
 */
async function readFileContentResponse(read: () => Promise<string>): Promise<Response> {
  try {
    return json({ content: await read() });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") return error("File not found", 404, "ENOENT");
    throw err;
  }
}

async function handleFileContent(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.searchParams.get("path");
  const ref = url.searchParams.get("ref") ?? undefined;
  const worktree = url.searchParams.get("worktree") ?? undefined;

  if (!path) {
    return error("Missing path parameter");
  }

  // Absolute path mode: resolve via ctx.resolveFilePath
  if (path.startsWith("/")) {
    // `preview=1` is a look only (Monaco's peek widgets): the file is not tracked for renames, and
    // a file outside every tree is read as the hint worktree's without joining its Others files.
    const preview = url.searchParams.get("preview") === "1";
    const resolved = preview
      ? resolvePreviewPath(ctx, path, url.searchParams.get("wt"))
      : resolveFilePathWithHint(ctx, path, url.searchParams.get("wt"));
    if (!resolved) {
      // A subscribed worktree would have taken the file as an external one, had it been on disk.
      const hint = url.searchParams.get("wt");
      if (hint && ctx.getWorktreeResources(hint) && !existsSync(path)) {
        return error("File not found", 404, "ENOENT");
      }
      // No `code`: the path is not in a subscribed worktree (yet), which says nothing about the file.
      return error("File not found in any active worktree", 404);
    }
    if (resolved.type === "detached") {
      return readFileContentResponse(() => resolved.service.readFileContent(resolved.name));
    }
    if (resolved.type === "external") {
      return readFileContentResponse(() =>
        resolved.resources.externalFilesService.readFileContent(resolved.absolutePath),
      );
    }
    return readFileContentResponse(async () => {
      const content = await Bun.file(join(resolved.tree.root, resolved.relativePath)).text();
      // An editor has this file open: follow it if it is renamed or moved.
      if (!preview) void resolved.tree.filesService.trackFile(resolved.relativePath);
      return content;
    });
  }

  // Relative path mode (legacy): use wt/ref params, returns { lines }
  // Accept ?worktree= as fallback for project resolution when ?wt= and ?project= are absent
  if (!url.searchParams.has("wt") && !url.searchParams.has("project") && worktree) {
    url.searchParams.set("wt", worktree);
  }
  const resolved = resolveProjectFromReq(new Request(url), ctx);
  if (resolved instanceof Response) return resolved;

  // If worktree is specified and no ref, read from disk
  if (worktree && !ref) {
    const lines = await git.getWorkingTreeFileContent(resolved.cwd, worktree, path);
    return json({ lines });
  }

  // Resolve symbolic refs in the same worktree that produced the diff. The
  // project repository may have a different HEAD, especially for bare repos.
  const wt = url.searchParams.get("wt") ?? worktree;
  const gitScope = wt && wt !== resolved.cwd ? wt : undefined;
  const lines = await git.getFileContent(resolved.cwd, path, ref, gitScope);
  return json({ lines });
}

/** A project's file is data, never a page of this server: media tags and fetches ignore these. */
const RAW_FILE_HEADERS = {
  "Content-Security-Policy": "sandbox",
  "X-Content-Type-Options": "nosniff",
};

// GET /api/file-raw - Serve raw binary file content with correct Content-Type
async function handleFileRaw(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.searchParams.get("path");

  if (!path) return error("Missing path parameter", 400);

  let fullPath: string;

  if (path.startsWith("/")) {
    // Absolute path mode: only a file the worktree owns or already lists in Others. Page elements
    // load this route (request-origin.ts), so the hint adds no file: the media frame that links
    // here already did.
    const resolved = ctx.resolveFilePath(path, url.searchParams.get("wt") ?? undefined);
    if (!resolved) return error("File not found in any active worktree", 404);
    fullPath = path;
  } else {
    // Relative path mode: requires wt parameter
    const worktree = url.searchParams.get("wt") ?? undefined;
    if (!worktree) return error("Missing wt parameter", 400);

    const resolved = resolveWorktreeFromReq(req, ctx);
    if (resolved instanceof Response) return resolved;

    git.validatePath(path);
    await git.validateWorktreePath(worktree, resolved.cwd);
    fullPath = join(worktree, path);
  }

  const file = Bun.file(fullPath);
  if (!(await file.exists())) return error("File not found", 404);

  const fileSize = file.size;
  const rangeHeader = req.headers.get("Range");

  // Support Range requests for video seeking
  if (rangeHeader) {
    const match = /bytes=(\d+)-(\d*)/.exec(rangeHeader);
    if (match) {
      const start = parseInt(match[1]!, 10);
      const end = match[2] ? parseInt(match[2]!, 10) : fileSize - 1;
      return new Response(file.slice(start, end + 1), {
        status: 206,
        headers: {
          "Content-Range": `bytes ${start}-${end}/${fileSize}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - start + 1),
          "Content-Type": file.type,
          ...RAW_FILE_HEADERS,
        },
      });
    }
  }

  return new Response(file, { headers: { "Accept-Ranges": "bytes", ...RAW_FILE_HEADERS } });
}

// GET /api/media-frame - Serve HTML wrapper page for media content in a sandboxed iframe
async function handleMediaFrame(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.searchParams.get("path");

  if (!path) return error("Missing path parameter", 400);
  // Checked first, since resolving can add the file to Others: only a file the frame shows.
  const mediaType = getMediaType(path);
  if (!mediaType) return error("Unsupported media type", 400);

  let fullPath: string;
  let rawUrl: string;

  if (path.startsWith("/")) {
    // Absolute path mode: resolve via ctx.resolveFilePath to validate ownership
    const resolved = resolveFilePathWithHint(ctx, path, url.searchParams.get("wt"));
    if (!resolved) return error("File not found in any active worktree", 404);
    fullPath = path;
    const wtParam = url.searchParams.get("wt");
    rawUrl = `/api/file-raw?path=${encodeURIComponent(path)}${wtParam ? `&wt=${encodeURIComponent(wtParam)}` : ""}`;
  } else {
    // Relative path mode: requires wt parameter
    const worktree = url.searchParams.get("wt") ?? undefined;
    if (!worktree) return error("Missing wt parameter", 400);

    const resolved = resolveWorktreeFromReq(req, ctx);
    if (resolved instanceof Response) return resolved;

    git.validatePath(path);
    await git.validateWorktreePath(worktree, resolved.cwd);
    fullPath = join(worktree, path);
    rawUrl = `/api/file-raw?path=${encodeURIComponent(path)}&wt=${encodeURIComponent(worktree)}`;
  }

  let bodyContent: string;
  if (mediaType === "svg") {
    // SVGs are inlined so scripts can run (for WAAPI/JS-driven animations). The CSP below
    // sandboxes the page into an opaque origin and gives it no network access, wherever it loads.
    // Only data:/blob: resources are allowed (for embedded images/fonts).
    const file = Bun.file(fullPath);
    if (!(await file.exists())) return error("File not found", 404);
    const svgContent = await file.text();
    bodyContent = `${svgContent}
    <script>
      // Sizes the SVG the way the viewer's zoom math expects (ContentSize in
      // components/pan-zoom/pan-zoom.ts). Its scripts share this window, so keep our names out of
      // the globals.
      (function () {
        var el = document.querySelector("svg");
        if (!el) return;
        // Measure it out of flow with the frame's caps lifted, in containing blocks of two sizes:
        // a box that does not change is the SVG's own size (attributes or CSS); one that does is
        // relative to the frame.
        var body = document.body;
        var svgCss = el.style.cssText;
        var bodyCss = body.style.cssText;
        el.style.cssText += ";position:absolute;max-width:none;max-height:none";
        function measure(px) {
          if (px) body.style.cssText = bodyCss + ";position:relative;width:" + px + "px;height:" + px + "px";
          var r = el.getBoundingClientRect();
          return { width: r.width, height: r.height };
        }
        var inFrame = measure(0);
        var small = measure(1000);
        var large = measure(2000);
        el.style.cssText = svgCss;
        body.style.cssText = bodyCss;
        var ownSize = small.width === large.width && small.height === large.height;
        var vb = el.viewBox && el.viewBox.baseVal;
        var hasViewBox = vb && vb.width > 0 && vb.height > 0;
        if (!ownSize && hasViewBox) {
          // Sized only by its viewBox (or percentages): the frame scales it to fit, enlarging it
          // if needed, and the viewBox is its 1:1 size. Percentages other than 100% are not
          // modelled.
          postDimensions(vb.width, vb.height, true);
          return;
        }
        if (!ownSize) {
          // Frame-relative with no viewBox: its drawing is never scaled, only its box.
          postDimensions(inFrame.width, inFrame.height);
          return;
        }
        if (!hasViewBox && small.width > 0 && small.height > 0) {
          // Without a viewBox the frame's cap would crop the drawing rather than shrink it, so
          // give it one, with its size pinned (a viewBox alone would make it fill the frame).
          el.setAttribute("width", small.width);
          el.setAttribute("height", small.height);
          el.setAttribute("viewBox", "0 0 " + small.width + " " + small.height);
        }
        postDimensions(small.width || 300, small.height || 150);
      })();
    </script>`;
  } else if (mediaType === "video") {
    bodyContent = `<video id="v" src="${rawUrl}" onloadedmetadata="postDimensions(this.videoWidth, this.videoHeight)"></video>
    <script>
      var v = document.getElementById("v");
      function postState() {
        window.parent.postMessage({
          type: "media-video-state",
          playing: !v.paused,
          currentTime: v.currentTime,
          duration: v.duration || 0,
          volume: v.volume,
          muted: v.muted,
          playbackRate: v.playbackRate,
          loop: v.loop,
        }, "*");
      }
      v.addEventListener("play", postState);
      v.addEventListener("pause", postState);
      v.addEventListener("timeupdate", postState);
      v.addEventListener("durationchange", postState);
      v.addEventListener("volumechange", postState);
      v.addEventListener("ratechange", postState);
      v.addEventListener("seeked", postState);
      v.addEventListener("ended", postState);
      window.addEventListener("message", function(e) {
        if (!e.data || e.data.type !== "media-command") return;
        switch (e.data.command) {
          case "toggle": v.paused ? v.play() : v.pause(); break;
          case "seek": v.currentTime = e.data.value; break;
          case "volume": v.volume = e.data.value; break;
          case "mute": v.muted = !v.muted; break;
          case "speed": v.playbackRate = e.data.value; break;
          case "step": v.pause(); v.currentTime = Math.max(0, Math.min(v.duration || 0, v.currentTime + e.data.value)); break;
          case "loop": v.loop = !v.loop; postState(); break;
        }
      });
    </script>`;
  } else {
    bodyContent = `<img src="${rawUrl}" onload="postDimensions(this.naturalWidth, this.naturalHeight)">`;
  }

  const html = `<!DOCTYPE html>
<html><head>
<script>
  // scalesToFit: the frame scales the media to fit, enlarging it if needed (see the SVG branch);
  // otherwise it draws at its natural size and only shrinks it to fit.
  function postDimensions(w, h, scalesToFit) {
    window.parent.postMessage(
      { type: "media-dimensions", width: w, height: h, scalesToFit: scalesToFit === true },
      "*"
    );
  }
  // Forward wheel events to parent for zoom/pan — wheel events inside the iframe
  // don't cross the browsing context boundary, so the parent can't capture them.
  document.addEventListener("wheel", function(e) {
    e.preventDefault();
    window.parent.postMessage({
      type: "media-wheel",
      deltaX: e.deltaX,
      deltaY: e.deltaY,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      clientX: e.clientX,
      clientY: e.clientY,
    }, "*");
  }, { passive: false });
</script>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  /* Chromium paints an opaque canvas behind a frame whose color scheme differs from its
     <iframe> element's, hiding the viewer's checkerboard under transparent pixels. This root and
     the <iframe> element (its inline style in MediaViewerPanel.tsx) both declare "light dark",
     which each resolves to the browser's preferred scheme (the OS's), so they match under either
     app theme; an inlined SVG's own :root rule cannot override it, and the SVG's
     prefers-color-scheme and light-dark() rules follow the OS. */
  :root { color-scheme: light dark !important; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; }
  body { display: flex; align-items: center; justify-content: center; }
  img, video, svg { display: block; max-width: 100%; max-height: 100%; }
</style>
</head>
<body>${bodyContent}</body></html>`;

  // CSP varies by media type, and its sandbox matches the <iframe sandbox> in MediaViewerPanel.
  // The response carries the sandbox itself, so the page is sandboxed wherever it loads, not only
  // in the viewer's frame:
  // - SVGs: inlined content may contain scripts (for animations). The page has an opaque origin
  //   (sandbox without allow-same-origin) and CSP blocks ALL network access (no server origin, no
  //   https:) so scripts can't reach the loxel API. Only data:/blob: for embedded resources.
  //   Main keeps the frame on the server (will-frame-navigate in app-navigation.ts).
  // - Images/Videos: loaded from /api/file-raw, so CSP needs the server origin, and the page keeps
  //   the server origin (allow-same-origin) so that load is same-origin rather than a cross-site
  //   subresource request, which request-origin.ts rejects. No untrusted scripts run — only our
  //   trusted inline code (postMessage, controls).
  const baseCsp = [
    mediaType === "svg" ? "sandbox allow-scripts" : "sandbox allow-scripts allow-same-origin",
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
  ];

  let csp: string;
  if (mediaType === "svg") {
    csp = [...baseCsp, "img-src data: blob:", "font-src data:"].join("; ");
  } else {
    const serverOrigin = new URL(req.url).origin;
    csp = [
      ...baseCsp,
      `img-src ${serverOrigin} data: blob:`,
      `media-src ${serverOrigin} data: blob:`,
      "font-src data:",
    ].join("; ");
  }

  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
    },
  });
}

// GET /api/diagnostics
async function handleDiagnostics(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveWorktreeFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  const url = new URL(req.url);
  const ref = url.searchParams.get("ref") ?? undefined;
  const worktree = url.searchParams.get("worktree") ?? undefined;

  try {
    let targetDir = resolved.wtPath;
    if (worktree && !ref) {
      await git.validateWorktreePath(worktree, resolved.cwd);
      targetDir = worktree;
    }
    const diagnostics = await getDiagnostics(targetDir, ref);
    return json({ diagnostics });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Diagnostics failed";
    return json({ diagnostics: [], error: message });
  }
}

// ---------------------------------------------------------------------------
// Worktree-scoped POST routes (extract worktreePath from body)
// ---------------------------------------------------------------------------

// POST /api/stage
async function handleStage(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const files = requireStringArray(body, "files");
  await git.stageFiles(resolved.wtPath, files);
  return json({ success: true });
}

// POST /api/unstage
async function handleUnstage(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const files = requireStringArray(body, "files");
  await git.unstageFiles(resolved.wtPath, files);
  return json({ success: true });
}

// POST /api/commit
async function handleCommit(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const message = requireString(body, "message");
  const commit = await git.createCommit(resolved.wtPath, message);
  return json({ commit });
}

// POST /api/checkout
async function handleCheckout(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const ref = requireString(body, "ref");
  await git.checkout(resolved.wtPath, ref);
  return json({ success: true });
}

// POST /api/reset
async function handleReset(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const commit = requireString(body, "commit");
  const mode = requireString(body, "mode");
  if (mode !== "soft" && mode !== "mixed" && mode !== "hard") {
    throw new Error("mode must be soft, mixed, or hard");
  }
  await git.reset(resolved.wtPath, commit, mode);
  return json({ success: true });
}

// POST /api/cherry-pick
async function handleCherryPick(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const commits = requireStringArray(body, "commits");
  await git.cherryPick(resolved.cwd, commits);
  return json({ success: true });
}

// POST /api/revert
async function handleRevert(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const commits = requireStringArray(body, "commits");
  await git.revert(resolved.cwd, commits);
  return json({ success: true });
}

// POST /api/branch/create
async function handleBranchCreate(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const name = requireString(body, "name");
  const startPoint = typeof body.startPoint === "string" ? body.startPoint : undefined;
  await git.createBranch(resolved.cwd, name, startPoint);
  return json({ success: true });
}

// POST /api/branch/delete
async function handleBranchDelete(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const name = requireString(body, "name");
  const force = typeof body.force === "boolean" ? body.force : undefined;
  await git.deleteBranch(resolved.cwd, name, force);
  return json({ success: true });
}

// POST /api/branch/rename
async function handleBranchRename(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const oldName = requireString(body, "oldName");
  const newName = requireString(body, "newName");
  await git.renameBranch(resolved.cwd, oldName, newName);
  return json({ success: true });
}

// POST /api/discard
async function handleDiscard(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  await git.validateWorktreePath(resolved.wtPath, resolved.cwd);
  // The Files panel sends absolute paths; git gets them relative to the worktree.
  const files: string[] = [];
  for (const file of requireStringArray(body, "files")) {
    const relPath = normalizeWorktreeRelativePath(file, resolved.wtPath);
    if (relPath instanceof Response) return relPath;
    if (!relPath) return error("Invalid path", 400);
    files.push(relPath);
  }
  await git.discardChanges(resolved.wtPath, files);
  return json({ success: true });
}

// POST /api/revert-to-head — discard all local changes (staged, unstaged, untracked) to files
async function handleRevertToHead(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const files = requireStringArray(body, "files");
  await git.validateWorktreePath(resolved.wtPath, resolved.cwd);
  await git.revertToHead(resolved.wtPath, files);
  return json({ success: true });
}

// POST /api/stage-hunk
async function handleStageHunk(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const patch = requireString(body, "patch");
  await git.stageHunk(resolved.wtPath, patch);
  return json({ success: true });
}

// POST /api/unstage-hunk
async function handleUnstageHunk(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const patch = requireString(body, "patch");
  await git.unstageHunk(resolved.wtPath, patch);
  return json({ success: true });
}

/** A conditional write found the file no longer holding what the client expected. */
class DiskChangedError extends Error {}

/**
 * For a write with `expectedContent` (a save retried after merging with what it read): check, right
 * before writing, that the file at `absolutePath` still holds that, so a change made since is
 * merged by the client rather than overwritten.
 */
async function assertDiskHolds(absolutePath: string, expected: string | undefined): Promise<void> {
  if (expected === undefined) return;
  const file = Bun.file(absolutePath);
  const current = (await file.exists()) ? await file.text() : null;
  if (current !== expected) throw new DiskChangedError(`${absolutePath} changed on disk`);
}

// POST /api/file-write — Write file content to disk with nonce for loop prevention. A 409
// `EDISKCHANGED` answers a write whose `expectedContent` the file no longer holds.
async function handleFileWrite(req: Request, ctx: RouteContext): Promise<Response> {
  try {
    return await writeFileFromRequest(req, ctx);
  } catch (err) {
    if (err instanceof DiskChangedError) return error(err.message, 409, "EDISKCHANGED");
    throw err;
  }
}

async function writeFileFromRequest(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const filePath = requireString(body, "path");
  let content = requireString(body, "content");
  const nonce = requireString(body, "nonce");
  const expected = typeof body.expectedContent === "string" ? body.expectedContent : undefined;
  const shouldFormat = body.format === true;
  const formattingSettings = shouldFormat
    ? parseFormatOnSaveSettings(body.formattingSettings)
    : undefined;

  // Returned to the client so it can tell the user why a save went out unformatted.
  let formatNotice: string | undefined;
  async function maybeFormat(c: string, fp: string, wtPath: string): Promise<string> {
    if (!shouldFormat || !formattingSettings) return c;
    const result = await ctx.formatContent(c, fp, wtPath, formattingSettings);
    formatNotice = result.notice;
    return result.content ?? c;
  }

  // Absolute path mode: resolve via ctx.resolveFilePath
  if (filePath.startsWith("/")) {
    const resolved = resolveFilePathWithHint(
      ctx,
      filePath,
      typeof body.worktreePath === "string" ? body.worktreePath : undefined,
      false,
    );
    if (!resolved) return error("File not found in any active worktree", 404);
    if (resolved.type === "detached") {
      await assertDiskHolds(filePath, expected);
      await resolved.service.writeFileContent(resolved.name, content, nonce);
      return json({ success: true });
    }
    if (resolved.type === "external") {
      await assertDiskHolds(resolved.absolutePath, expected);
      await resolved.resources.externalFilesService.writeFileContent(
        resolved.absolutePath,
        content,
        nonce,
      );
      return json({ success: true });
    }
    const { tree, relativePath } = resolved;
    if (!relativePath) return error("Cannot write to a folder", 400);
    // Formatters are detected per worktree, so only the worktree's own files are formatted
    // (Others folders, drafts and external files are written as-is).
    if (tree.root === resolved.wtPath) content = await maybeFormat(content, filePath, tree.root);
    await tree.filesService.writeFile(relativePath, nonce, async () => {
      await assertDiskHolds(join(tree.root, relativePath), expected);
      await Bun.write(join(tree.root, relativePath), content);
    });
    void tree.filesService.trackFile(relativePath);
    return json({ success: true, content, formatNotice });
  }

  // Relative path mode (legacy): use worktreePath from body
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;

  content = await maybeFormat(content, filePath, resolved.wtPath);

  const write = async () => {
    await assertDiskHolds(join(resolved.wtPath, filePath), expected);
    await git.writeWorkingTreeFileContent(resolved.cwd, resolved.wtPath, filePath, content);
  };
  const resources = ctx.getWorktreeResources(resolved.wtPath);
  if (resources) {
    await resources.filesService.writeFile(filePath, nonce, write);
  } else {
    // Fallback for when no subscriber has activated resources yet
    await write();
  }
  return json({ success: true, content, formatNotice });
}

// GET /api/detected-formatters?wt= — Return auto-detected formatters for a worktree
function handleDetectedFormatters(req: Request, ctx: RouteContext): Response {
  const url = new URL(req.url);
  const wtPath = url.searchParams.get("wt");
  if (!wtPath) return error("Missing wt parameter", 400);
  const formatters = ctx.getDetectedFormatters(wtPath);
  return json({ formatters });
}

// GET /api/editorconfig?path=<abs>&wt= — The .editorconfig properties for a file. Only files in a
// tree (the worktree or an Others folder) have any: the lookup stops at the tree root, and drafts
// and individually opened external files have no tree.
async function handleEditorConfig(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.searchParams.get("path");
  if (!path || !isAbsolute(path)) return error("Missing or relative path parameter", 400);
  const resolved = ctx.resolveFilePath(path, url.searchParams.get("wt") ?? undefined);
  const response: EditorConfigResponse = {
    properties:
      resolved?.type === "tree" && resolved.relativePath
        ? await resolveEditorConfig(
            join(resolved.tree.root, resolved.relativePath),
            resolved.tree.root,
          )
        : {},
  };
  return json(response);
}

/**
 * The worktree path of a `wt` query parameter, once it is known to be a real worktree of its
 * project: resolving a language's toolchain may run tools in the directory.
 */
async function worktreeFromQuery(req: Request, ctx: RouteContext): Promise<string | Response> {
  const resolved = resolveWorktreeFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;
  return validatedWorktreePath(resolved.wtPath, resolved.cwd);
}

async function validatedWorktreePath(wtPath: string, cwd: string): Promise<string | Response> {
  const absolute = resolve(wtPath);
  try {
    await git.validateWorktreePath(absolute, cwd);
  } catch {
    return error("Not a worktree of this project", 400);
  }
  return absolute;
}

/** Every language toolchain's GET routes, given the validated worktree of their `wt` parameter. */
const toolchainGetRoutes = Object.fromEntries(
  toolchainStatusModules
    .flatMap(({ routes: { GET } }) => Object.entries(GET))
    .map(([route, handle]): [string, RouteHandler] => [
      route,
      async (req, ctx) => {
        const wtPath = await worktreeFromQuery(req, ctx);
        return wtPath instanceof Response ? wtPath : handle(wtPath);
      },
    ]),
);

/** Every language toolchain's POST routes, given the validated worktree of `worktreePath`. */
const toolchainPostRoutes = Object.fromEntries(
  toolchainStatusModules
    .flatMap(({ routes: { POST } }) => Object.entries(POST))
    .map(([route, handle]): [string, RouteHandler] => [
      route,
      async (req, ctx) => {
        const body = await parseBody(req);
        const resolved = resolveProjectFromBody(body, ctx);
        if (resolved instanceof Response) return resolved;
        const wtPath = await validatedWorktreePath(resolved.wtPath, resolved.cwd);
        return wtPath instanceof Response ? wtPath : handle(wtPath, body);
      },
    ]),
);

async function handleGetRepoTrust(req: Request, ctx: RouteContext): Promise<Response> {
  const wtPath = await worktreeFromQuery(req, ctx);
  return wtPath instanceof Response ? wtPath : json(getRepoTrustStatus(wtPath));
}

const REPO_TRUST_DECISIONS: readonly RepoTrustDecision[] = ["trusted", "declined", "undecided"];

function isRepoTrustDecision(value: unknown): value is RepoTrustDecision {
  return REPO_TRUST_DECISIONS.some((decision) => decision === value);
}

/**
 * Answer for a worktree's repository, or forget an answer by repository id: a repository no project
 * uses has no worktree to name, and forgetting can only take trust away.
 */
async function handleSetRepoTrust(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const { decision } = body;
  if (!isRepoTrustDecision(decision)) return error("Missing 'decision' in body", 400);
  if (typeof body.repositoryId === "string") {
    if (decision !== "undecided") return error("Only forgetting takes a repository id", 400);
    forgetRepoTrust(body.repositoryId);
    return json({ success: true });
  }
  const resolved = resolveProjectFromBody(body, ctx);
  if (resolved instanceof Response) return resolved;
  const wtPath = await validatedWorktreePath(resolved.wtPath, resolved.cwd);
  if (wtPath instanceof Response) return wtPath;
  setRepoTrustDecision(wtPath, decision, { unlessTrusted: body.unlessTrusted === true });
  return json(getRepoTrustStatus(wtPath));
}

/** Every project's repository and every stored answer, for Settings > Security. */
async function handleListRepoTrust(): Promise<Response> {
  const { projects } = await projectStore.loadProjects();
  const worktrees = await Promise.all(
    projects.map(async (project) => {
      // A project whose folder is gone has nothing to answer through; its stored answer is still
      // listed. A bare root is not a worktree the trust route accepts, so it answers through those.
      if (!existsSync(project.path)) return [];
      if (!project.isBare) return [project.path];
      try {
        return (await listManagedWorktrees(project.path)).map((wt) => wt.path);
      } catch {
        return [];
      }
    }),
  );
  const response: RepoTrustListResponse = { repositories: listRepoTrust(worktrees.flat()) };
  return json(response);
}

// ---------------------------------------------------------------------------
// Service-dependent routes: files panel
// ---------------------------------------------------------------------------

/**
 * The tree that owns `absolutePath` within worktree `wt`: an Others folder when the path is
 * outside the worktree and inside one of its open folders, the worktree's own tree otherwise
 * (callers then reject paths that escape it).
 */
function treeForPath(wt: string, resources: WorktreeResources, absolutePath: string): FileTree {
  if (isWithin(absolutePath, wt)) {
    return worktreeTree(wt, resources);
  }
  const folder = resources.externalFoldersService.find(absolutePath);
  return folder ?? worktreeTree(wt, resources);
}

/**
 * Resolve a files-panel directory (absolute, or relative to `wt`) to its tree and its path
 * relative to that tree's root. Null when no active worktree owns it.
 */
function resolveTreeDir(
  rawDir: string,
  wtParam: string | null | undefined,
  ctx: RouteContext,
): { tree: FileTree; relDir: string; consumer: string } | null {
  if (!rawDir.startsWith("/")) {
    const resources = wtParam ? ctx.getWorktreeResources(wtParam) : undefined;
    if (!wtParam || !resources) return null;
    return { tree: worktreeTree(wtParam, resources), relDir: rawDir, consumer: wtParam };
  }

  // A worktree root
  const rootResources = ctx.getWorktreeResources(rawDir);
  if (rootResources) {
    return { tree: worktreeTree(rawDir, rootResources), relDir: "", consumer: rawDir };
  }

  // A directory inside a worktree, or an Others folder or a directory inside one
  const resolved = ctx.resolveFilePath(rawDir, wtParam ?? undefined);
  if (resolved?.type !== "tree") return null;
  return { tree: resolved.tree, relDir: resolved.relativePath, consumer: resolved.wtPath };
}

// GET /api/files?wt=&dir= — list directory contents for the project files panel
async function handleFiles(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const rawDir = url.searchParams.get("dir") ?? "";
  const wtParam = url.searchParams.get("wt");
  if (!rawDir.startsWith("/") && !wtParam) return error("Missing wt parameter", 400);

  const target = resolveTreeDir(rawDir, wtParam, ctx);
  if (!target) {
    // A relative dir of an inactive worktree: resources are created on subscribe.
    return rawDir.startsWith("/") ? error("Directory not in any active worktree", 404) : json([]);
  }
  const { tree, relDir } = target;

  // Validate relative dir to prevent path traversal
  const denied = await assertContained(tree.root, relDir);
  if (denied) return denied;

  try {
    const entries = await tree.filesService.getDirContents(relDir, target.consumer);
    return json(entries);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to read directory";
    return error(message, 500);
  }
}

// POST /api/files/unwatch — clear cached directory contents for a collapsed directory
async function handleFilesUnwatch(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawDir = typeof body.dir === "string" ? body.dir : "";
  const wtParam = typeof body.wt === "string" ? body.wt : undefined;
  if (!rawDir.startsWith("/") && !wtParam) return error("Missing wt in body", 400);

  const target = resolveTreeDir(rawDir, wtParam, ctx);
  if (!target) return json({ ok: true });

  if (target.relDir) {
    try {
      git.validatePath(target.relDir);
    } catch {
      return error("Invalid directory path", 400);
    }
  }

  target.tree.filesService.unwatchDir(target.relDir, target.consumer);
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Service-dependent routes: file operations (rename, delete, move, undo, redo)
// ---------------------------------------------------------------------------

/** Verify that a relative path resolves inside the worktree (prevents symlink escapes). */
async function assertContained(worktreeCwd: string, relPath: string): Promise<Response | null> {
  if (!relPath) return null;
  try {
    git.validatePath(relPath);
  } catch {
    return error("Invalid path", 400);
  }
  const realWorktree = await realpath(worktreeCwd).catch(() => worktreeCwd);
  const real = await realpath(resolve(worktreeCwd, relPath)).catch(() => null);
  if (!real || (!real.startsWith(realWorktree + "/") && real !== realWorktree)) {
    return error("Path outside worktree", 400);
  }
  return null;
}

/**
 * Resolve a file operation's worktree and the tree it acts on, chosen by the operation's main
 * path: an absolute path inside one of the worktree's Others folders acts on that folder.
 */
function resolveFileOps(
  body: Record<string, unknown>,
  ctx: RouteContext,
  rawPath = "",
): { resources: WorktreeResources; tree: FileTree } | Response {
  const wt = typeof body.wt === "string" ? body.wt : undefined;
  if (!wt) return error("Missing wt in body", 400);
  const resources = ctx.getWorktreeResources(wt);
  if (!resources) return error("Worktree not active", 503);
  const tree = rawPath.startsWith("/")
    ? treeForPath(wt, resources, rawPath)
    : worktreeTree(wt, resources);
  return { resources, tree };
}

/** Convert an absolute path to relative if it starts with the worktree prefix. */
function toRelativePath(rawPath: string, worktreeCwd: string): string {
  return rawPath.startsWith("/") ? relative(worktreeCwd, rawPath) : rawPath;
}

/** Normalize an absolute-or-relative worktree path to a safe relative path. */
function normalizeWorktreeRelativePath(rawPath: string, worktreeCwd: string): string | Response {
  if (!rawPath) return "";
  const relPath = toRelativePath(rawPath, worktreeCwd);
  if (relPath === "") return "";
  if (relPath === ".." || relPath.startsWith("../") || relPath.startsWith("/")) {
    return error("Path outside worktree", 400);
  }
  try {
    git.validatePath(relPath);
  } catch {
    return error("Invalid path", 400);
  }
  return relPath;
}

/** Convert result paths back to absolute if the original input was absolute. */
function toAbsoluteResult<T extends { newPath?: string; path?: string }>(
  result: T,
  wasAbsolute: boolean,
  worktreeCwd: string,
): T {
  if (!wasAbsolute) return result;
  if (result.newPath !== undefined)
    return { ...result, newPath: join(worktreeCwd, result.newPath) };
  if (result.path !== undefined) return { ...result, path: join(worktreeCwd, result.path) };
  return result;
}

/**
 * Refresh the tree an undo/redo acted on and return its result for the client. Results from an
 * Others folder are made absolute: the client resolves relative paths against the worktree.
 */
async function applyHistoryStep(
  resources: WorktreeResources,
  step: HistoryStep,
): Promise<FileOperationResult> {
  if (step.service === resources.fileOpsService) {
    await resources.filesService.notifyChanges(getAffectedPaths(step.result));
    return step.result;
  }
  const folder = resources.externalFoldersService
    .all()
    .find((f) => f.fileOpsService === step.service);
  // Closing a folder disposes its service, whose emptied stacks make the history skip it.
  if (!folder) throw new Error("Undo history refers to a folder that is no longer open");
  await folder.filesService.notifyChanges(getAffectedPaths(step.result));
  return absoluteOperationResult(step.result, folder.root);
}

function absoluteOperationResult(result: FileOperationResult, root: string): FileOperationResult {
  switch (result.type) {
    case "rename":
    case "move":
      return {
        ...result,
        oldPath: join(root, result.oldPath),
        newPath: join(root, result.newPath),
      };
    case "delete":
    case "restore":
    case "create":
      return { ...result, path: join(root, result.path) };
    default: {
      const _exhaustive: never = result;
      throw new Error(`Unknown file operation result type: ${String(_exhaustive)}`);
    }
  }
}

/** Extract relative paths affected by an undo/redo result for tree notification. */
function getAffectedPaths(result: FileOperationResult): string[] {
  switch (result.type) {
    case "rename":
    case "move":
      return [result.oldPath, result.newPath];
    case "delete":
    case "restore":
    case "create":
      return [result.path];
    default: {
      const _exhaustive: never = result;
      throw new Error(`Unknown file operation result type: ${String(_exhaustive)}`);
    }
  }
}

// POST /api/files/rename
async function handleFileRename(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawPath = requireString(body, "path");
  const newName = requireString(body, "newName");
  const resolved = resolveFileOps(body, ctx, rawPath);
  if (resolved instanceof Response) return resolved;
  const isAbsolute = rawPath.startsWith("/");
  const path = toRelativePath(rawPath, resolved.tree.root);
  const denied = await assertContained(resolved.tree.root, path);
  if (denied) return denied;
  try {
    const result = await resolved.tree.fileOpsService.rename(path, newName);
    await resolved.tree.filesService.notifyChanges([path, result.newPath]);
    return json(toAbsoluteResult(result, isAbsolute, resolved.tree.root));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Rename failed", 400);
  }
}

// POST /api/files/delete
async function handleFileDelete(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawPath = requireString(body, "path");
  const resolved = resolveFileOps(body, ctx, rawPath);
  if (resolved instanceof Response) return resolved;
  const path = toRelativePath(rawPath, resolved.tree.root);
  const denied = await assertContained(resolved.tree.root, path);
  if (denied) return denied;
  try {
    await resolved.tree.fileOpsService.delete(path);
    await resolved.tree.filesService.notifyChanges([path]);
    return json({ success: true });
  } catch (err) {
    return error(err instanceof Error ? err.message : "Delete failed", 400);
  }
}

// POST /api/files/move
async function handleFileMove(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawSrcPath = requireString(body, "srcPath");
  const resolved = resolveFileOps(body, ctx, rawSrcPath);
  if (resolved instanceof Response) return resolved;
  const rawDestDir = typeof body.destDir === "string" ? body.destDir : "";
  const isAbsolute = rawSrcPath.startsWith("/");
  const srcPath = toRelativePath(rawSrcPath, resolved.tree.root);
  const destDir = rawDestDir.startsWith("/")
    ? toRelativePath(rawDestDir, resolved.tree.root)
    : rawDestDir;
  const denied = await assertContained(resolved.tree.root, srcPath);
  if (denied) return denied;
  if (destDir) {
    const destDenied = await assertContained(resolved.tree.root, destDir);
    if (destDenied) return destDenied;
  }
  try {
    const result = await resolved.tree.fileOpsService.move(srcPath, destDir);
    await resolved.tree.filesService.notifyChanges([srcPath, result.newPath]);
    return json(toAbsoluteResult(result, isAbsolute, resolved.tree.root));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Move failed", 400);
  }
}

// POST /api/files/undo
async function handleFileUndo(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveFileOps(body, ctx);
  if (resolved instanceof Response) return resolved;
  try {
    const step = await resolved.resources.fileOpsHistory.undo();
    return json({ result: step ? await applyHistoryStep(resolved.resources, step) : null });
  } catch (err) {
    return error(err instanceof Error ? err.message : "Undo failed", 500);
  }
}

// POST /api/files/redo
async function handleFileRedo(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const resolved = resolveFileOps(body, ctx);
  if (resolved instanceof Response) return resolved;
  try {
    const step = await resolved.resources.fileOpsHistory.redo();
    return json({ result: step ? await applyHistoryStep(resolved.resources, step) : null });
  } catch (err) {
    return error(err instanceof Error ? err.message : "Redo failed", 500);
  }
}

// POST /api/files/create-file
async function handleFileCreateFile(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawDir = typeof body.dir === "string" ? body.dir : "";
  const resolved = resolveFileOps(body, ctx, rawDir);
  if (resolved instanceof Response) return resolved;
  const isAbsolute = rawDir.startsWith("/");
  const dir = toRelativePath(rawDir, resolved.tree.root);
  const name = typeof body.name === "string" ? body.name : "Untitled.md";
  if (dir) {
    const denied = await assertContained(resolved.tree.root, dir);
    if (denied) return denied;
  }
  try {
    const result = await resolved.tree.fileOpsService.createFile(dir, name);
    await resolved.tree.filesService.notifyChanges([result.path]);
    return json(toAbsoluteResult(result, isAbsolute, resolved.tree.root));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Create file failed", 400);
  }
}

// POST /api/files/create-dir
async function handleFileCreateDir(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawDir = typeof body.dir === "string" ? body.dir : "";
  const resolved = resolveFileOps(body, ctx, rawDir);
  if (resolved instanceof Response) return resolved;
  const isAbsolute = rawDir.startsWith("/");
  const dir = toRelativePath(rawDir, resolved.tree.root);
  const name = typeof body.name === "string" ? body.name : "Untitled";
  if (dir) {
    const denied = await assertContained(resolved.tree.root, dir);
    if (denied) return denied;
  }
  try {
    const result = await resolved.tree.fileOpsService.createDir(dir, name);
    await resolved.tree.filesService.notifyChanges([result.path]);
    return json(toAbsoluteResult(result, isAbsolute, resolved.tree.root));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Create directory failed", 400);
  }
}

// POST /api/files/copy
async function handleFileCopy(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawSrcPath = requireString(body, "srcPath");
  const resolved = resolveFileOps(body, ctx, rawSrcPath);
  if (resolved instanceof Response) return resolved;
  const rawDestDir = typeof body.destDir === "string" ? body.destDir : "";
  const isAbsolute = rawSrcPath.startsWith("/");
  const srcPath = toRelativePath(rawSrcPath, resolved.tree.root);
  const destDir = rawDestDir.startsWith("/")
    ? toRelativePath(rawDestDir, resolved.tree.root)
    : rawDestDir;
  const denied = await assertContained(resolved.tree.root, srcPath);
  if (denied) return denied;
  if (destDir) {
    const destDenied = await assertContained(resolved.tree.root, destDir);
    if (destDenied) return destDenied;
  }
  try {
    const result = await resolved.tree.fileOpsService.copy(srcPath, destDir);
    await resolved.tree.filesService.notifyChanges([result.newPath]);
    return json(toAbsoluteResult(result, isAbsolute, resolved.tree.root));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Copy failed", 400);
  }
}

// ---------------------------------------------------------------------------
// Service-dependent routes: detached files
// ---------------------------------------------------------------------------

/** The drafts `wt` names: an active worktree's, or Home's (`HOME_KEY`). */
function draftsFor(ctx: RouteContext, wt: string): DetachedFilesService | undefined {
  return wt === HOME_KEY ? ctx.homeDrafts : ctx.getWorktreeResources(wt)?.detachedFilesService;
}

// GET /api/detached-files?wt=
function handleDetachedFiles(req: Request, ctx: RouteContext): Response {
  const url = new URL(req.url);
  const wt = url.searchParams.get("wt");
  if (!wt) return error("Missing wt parameter", 400);
  return json(draftsFor(ctx, wt)?.listFiles() ?? []);
}

// GET /api/external-files?wt= — list the Others section (open folders, then open files)
function handleExternalFiles(req: Request, ctx: RouteContext): Response {
  const url = new URL(req.url);
  const wt = url.searchParams.get("wt");
  if (!wt) return error("Missing wt parameter", 400);
  const resources = ctx.getWorktreeResources(wt);
  if (!resources) return json([]);
  return json(listOthers(resources));
}

// GET /api/detached-file-content?wt=&name=
async function handleDetachedFileContent(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const wt = url.searchParams.get("wt");
  if (!wt) return error("Missing wt parameter", 400);
  const drafts = draftsFor(ctx, wt);
  if (!drafts) return error("Worktree not active", 503);
  const name = url.searchParams.get("name");
  if (!name) return error("Missing name parameter", 400);
  if (name.includes("/") || name.includes("..")) return error("Invalid file name", 400);
  try {
    const content = await drafts.readFileContent(name);
    return json({ content });
  } catch {
    return error("File not found", 404);
  }
}

// POST /api/detached-file-create
async function handleDetachedFileCreate(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const wt = typeof body.wt === "string" ? body.wt : undefined;
  if (!wt) return error("Missing wt in body", 400);
  const drafts = draftsFor(ctx, wt);
  if (!drafts) return error("Worktree not active", 503);
  const prefix = requireString(body, "prefix");
  const ext = typeof body.ext === "string" ? body.ext : undefined;
  if (prefix.includes("/") || prefix.includes("..")) return error("Invalid prefix", 400);
  if (ext && (ext.includes("/") || ext.includes(".."))) return error("Invalid extension", 400);
  const content = typeof body.content === "string" ? body.content : undefined;
  const name = await drafts.createFile(prefix, ext, content);
  return json({ name, path: join(drafts.dir, name) });
}

// POST /api/detached-file-move
async function handleDetachedFileMove(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const wt = typeof body.wt === "string" ? body.wt : undefined;
  if (!wt) return error("Missing wt in body", 400);
  if (wt === HOME_KEY) return error("Home's drafts belong to no project", 400);
  const resources = ctx.getWorktreeResources(wt);
  if (!resources) return error("Worktree not active", 503);
  const rawName = typeof body.name === "string" ? body.name : undefined;
  const srcPath = typeof body.path === "string" ? body.path : undefined;
  const name = srcPath?.startsWith("/") ? basename(srcPath) : rawName;
  if (!name) return error("Missing name or path in body", 400);
  const rawDestPath = typeof body.destPath === "string" ? body.destPath : "";
  const destPath = normalizeWorktreeRelativePath(rawDestPath, wt);
  if (destPath instanceof Response) return destPath;
  if (name.includes("/") || name.includes("..")) return error("Invalid file name", 400);

  try {
    const newPath = await resources.detachedFilesService.moveToProject(name, destPath, wt);
    return json({ newPath });
  } catch (err) {
    return error(err instanceof Error ? err.message : "Move failed", 500);
  }
}

// POST /api/detached-file-delete
async function handleDetachedFileDelete(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const wt = typeof body.wt === "string" ? body.wt : undefined;
  if (!wt) return error("Missing wt in body", 400);
  const drafts = draftsFor(ctx, wt);
  if (!drafts) return error("Worktree not active", 503);
  const rawName = typeof body.name === "string" ? body.name : undefined;
  const path = typeof body.path === "string" ? body.path : undefined;
  const name = path?.startsWith("/") ? basename(path) : rawName;
  if (!name) return error("Missing name or path in body", 400);
  if (name.includes("/") || name.includes("..")) return error("Invalid file name", 400);
  await drafts.deleteFile(name);
  return json({ success: true });
}

// POST /api/detached-file-rename
async function handleDetachedFileRename(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const wt = typeof body.wt === "string" ? body.wt : undefined;
  if (!wt) return error("Missing wt in body", 400);
  const drafts = draftsFor(ctx, wt);
  if (!drafts) return error("Worktree not active", 503);
  const rawOldName = typeof body.oldName === "string" ? body.oldName : undefined;
  const oldPath = typeof body.path === "string" ? body.path : undefined;
  const oldName = oldPath?.startsWith("/") ? basename(oldPath) : rawOldName;
  if (!oldName) return error("Missing oldName or path in body", 400);
  const newName = requireString(body, "newName");
  if (oldName.includes("/") || oldName.includes("..")) return error("Invalid old file name", 400);
  if (newName.includes("/") || newName.includes("..")) return error("Invalid new file name", 400);

  try {
    await drafts.renameFile(oldName, newName);
    return json({ success: true, path: join(drafts.dir, newName) });
  } catch (err) {
    return error(err instanceof Error ? err.message : "Rename failed", 500);
  }
}

// POST /api/detached-file-copy-to-project
async function handleDetachedFileCopyToProject(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const wt = typeof body.wt === "string" ? body.wt : undefined;
  if (!wt) return error("Missing wt in body", 400);
  if (wt === HOME_KEY) return error("Home's drafts belong to no project", 400);
  const resources = ctx.getWorktreeResources(wt);
  if (!resources) return error("Worktree not active", 503);
  const rawName = typeof body.name === "string" ? body.name : undefined;
  const srcPath = typeof body.path === "string" ? body.path : undefined;
  const name = srcPath?.startsWith("/") ? basename(srcPath) : rawName;
  if (!name) return error("Missing name or path in body", 400);
  if (name.includes("/") || name.includes("..")) return error("Invalid file name", 400);
  const rawDestPath = typeof body.destPath === "string" ? body.destPath : "";
  const destPath = normalizeWorktreeRelativePath(rawDestPath, wt);
  if (destPath instanceof Response) return destPath;

  try {
    const newPath = await resources.detachedFilesService.copyToProject(name, destPath, wt);
    return json({ newPath });
  } catch (err) {
    return error(err instanceof Error ? err.message : "Copy failed", 500);
  }
}

// ---------------------------------------------------------------------------
// No-context routes (project list, browse, version, logs, wt config, update)
// ---------------------------------------------------------------------------

/** Fast heuristic: check for .git (regular repo) or HEAD+objects (bare repo). */
function looksLikeGitRepo(dirPath: string): boolean {
  if (existsSync(join(dirPath, ".git"))) return true;
  return existsSync(join(dirPath, "HEAD")) && existsSync(join(dirPath, "objects"));
}

// GET /api/browse?path=/some/dir — list child directories for the folder picker
function handleBrowse(req: Request, _ctx: RouteContext): Response {
  const url = new URL(req.url);
  const rawPath = url.searchParams.get("path") ?? homedir();
  const dirPath = resolve(rawPath.replace(/^~/, homedir()));

  try {
    const entries = readdirSync(dirPath, { withFileTypes: true });
    const dirs: BrowseEntry[] = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const fullPath = join(dirPath, entry.name);
      dirs.push({ name: entry.name, path: fullPath, isGitRepo: looksLikeGitRepo(fullPath) });
    }

    dirs.sort((a, b) => a.name.localeCompare(b.name));
    return json({ path: dirPath, dirs });
  } catch {
    return json({ path: dirPath, dirs: [] });
  }
}

// ---------------------------------------------------------------------------
// Add Project Wizard routes
// ---------------------------------------------------------------------------

function expandTilde(p: string): string {
  return resolve(p.replace(/^~/, homedir()));
}

function requireSetup(body: Record<string, unknown>): WorkspaceSetup {
  const setup = requireString(body, "setup");
  if (setup !== "single" && setup !== "multi") {
    throw new Error("setup must be 'single' or 'multi'");
  }
  return setup;
}

function parseStringArray(body: Record<string, unknown>, field: string): string[] {
  const value = body[field];
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === "string");
}

export function validateCopyFiles(copyFiles: string[]): void {
  for (const file of copyFiles) {
    const segments = file.split(/[\\/]/);
    if (
      !file ||
      isAbsolute(file) ||
      segments.some((segment) => segment === "" || segment === "." || segment === "..")
    ) {
      throw new Error(`Copy file must be a relative path without traversal: ${file}`);
    }
  }
}

function copyFilesValidationResponse(copyFiles: string[]): Response | null {
  try {
    validateCopyFiles(copyFiles);
    return null;
  } catch (err) {
    return error(describeError(err, "Invalid copy file"), 400);
  }
}

function validateCloneUrl(url: string): void {
  if (url.startsWith("-")) {
    throw new Error("Invalid clone URL");
  }
}

async function createInitialCommit(bareRepoPath: string): Promise<void> {
  const result = measureSpawn("git commit", () =>
    Bun.spawnSync(["git", "commit", "--allow-empty", "-m", "Initial commit"], {
      cwd: bareRepoPath,
      env: { ...process.env, GIT_DIR: bareRepoPath, GIT_WORK_TREE: bareRepoPath },
    }),
  );
  if (result.exitCode !== 0) {
    throw new Error(`Failed to create initial commit: ${result.stderr.toString()}`);
  }
}

/**
 * What `wt doctor` finds in an existing repository, without the checks that are ok, and the
 * `wt init` fixes for the rest. Undefined when the repository cannot be inspected.
 */
async function repoSetupPlan(repoPath: string): Promise<RepoSetupPlan | undefined> {
  try {
    const plan = await planInit(repoPath);
    const checks = plan.checks.filter((check) => check.status !== "ok");
    const ids = new Set(checks.map((check) => check.id));
    return { checks, actions: plan.actions.filter((action) => ids.has(action.check)) };
  } catch (err) {
    wtLog.warn("Failed to plan the repository's setup", { path: repoPath, error: err });
    return undefined;
  }
}

/** The optional `apply` list of a request body: known `wt init` action ids that can go together. */
function parseInitActions(body: Record<string, unknown>): InitActionId[] {
  if (body.apply === undefined) return [];
  const apply = requireStringArray(body, "apply");
  const known = new Set<string>(INIT_ACTION_ORDER);
  const unknown = apply.find((id) => !known.has(id));
  if (unknown !== undefined) throw new Error(`Unknown setup action '${unknown}'`);
  const ids = apply.filter((id): id is InitActionId => known.has(id));
  if (ids.includes("worktree-metadata-on") && ids.includes("worktree-metadata-off")) {
    throw new Error("Cannot turn worktree metadata both on and off");
  }
  return ids;
}

/**
 * A project set up with `wt init` fixes: the first worktree whose `init.wt.sh` was held back
 * (`firstWorktree`, or one a fix added), and the fixes that failed. A repository a fix already changed is added anyway, so the user can
 * work in it and see what is left, rather than finding it changed and not added.
 */
function withSetupOutcome(
  project: Project,
  results: InitResult[],
  firstWorktree?: AddResult,
): ProjectSetupResult {
  const added = [
    firstWorktree,
    ...results.flatMap((result) => result.outcomes.map((o) => o.worktree)),
  ];
  const held = added.find((worktree) => worktree?.hookSkipped);
  const setupFailures = failedInitActions(results);
  if (setupFailures)
    wtLog.warn("Repository setup partly failed", { path: project.path, setupFailures });
  return {
    ...project,
    ...(held && { initHookSkippedAt: held.path }),
    ...(setupFailures && { setupFailures }),
  };
}

/** A message naming every applied `wt init` fix that failed, or null when none did. */
function failedInitActions(results: InitResult[]): string | null {
  const failed = results
    .flatMap((result) => result.outcomes)
    .filter((outcome) => outcome.status === "failed");
  if (failed.length === 0) return null;
  return failed.map((outcome) => `${outcome.id}: ${outcome.error ?? "failed"}`).join("; ");
}

const EXISTING_GIT_ENTRY =
  "This folder already has a .git entry, but git cannot open it as a repository, so Loxel will not initialize git here. Run `git status` in the folder to see why.";
const INIT_OVER_GIT_ENTRY =
  "This folder already has a .git entry, so Loxel will not initialize git over it. Add the folder as an existing repository instead.";

/**
 * Whether `dirPath` holds a `.git` entry of any kind, a dangling symlink included. `git init`
 * reinitializes over one and keeps its config and hooks, so Loxel never initializes there.
 */
function hasGitEntry(dirPath: string): boolean {
  return lstatSync(join(dirPath, ".git"), { throwIfNoEntry: false }) !== undefined;
}

// POST /api/projects/detect — detect what a path points to
async function handleDetectPath(req: Request, _ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const rawPath = requireString(body, "path");
  const dirPath = expandTilde(rawPath);

  try {
    const exists = existsSync(dirPath);
    if (!exists) {
      const result: DetectPathResult = { type: "path-not-found", path: dirPath, name: "" };
      return json(result);
    }

    const repoType = await detectRepoType(dirPath);

    if (repoType === "bare") {
      const result: DetectPathResult = {
        type: "git-repo-bare",
        path: dirPath,
        name: basename(dirPath).replace(/\.git$/, ""),
        setup: await repoSetupPlan(dirPath),
      };
      return json(result);
    }

    if (repoType === "regular" || repoType === "worktree") {
      const gitRoot = await git.getGitRoot(dirPath);
      let branch: string | undefined;
      let dirty = false;
      try {
        branch = await getCurrentBranch(gitRoot);
      } catch {
        // detached HEAD
      }
      try {
        dirty = await hasUncommittedChanges(gitRoot);
      } catch {
        // ignore
      }
      const result: DetectPathResult = {
        type: "git-repo-regular",
        path: gitRoot,
        name: basename(gitRoot),
        branch,
        hasUncommittedChanges: dirty,
        // A linked worktree is added as a checkout of its own, while `wt init` fixes would apply
        // to the repository it belongs to, so it gets none.
        setup: repoType === "regular" ? await repoSetupPlan(gitRoot) : undefined,
      };
      return json(result);
    }

    if (hasGitEntry(dirPath)) {
      const result: DetectPathResult = {
        type: "invalid",
        path: dirPath,
        name: "",
        error: EXISTING_GIT_ENTRY,
      };
      return json(result);
    }

    // empty or non-git directory
    const result: DetectPathResult = {
      type: "non-repo-folder",
      path: dirPath,
      name: basename(dirPath),
    };
    return json(result);
  } catch {
    const result: DetectPathResult = { type: "invalid", path: dirPath, name: "" };
    return json(result);
  }
}

// GET /api/projects/scan-suggestions?path=... — auto-detect files and commands for workspace setup
async function handleScanSuggestions(req: Request, _ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const rawPath = url.searchParams.get("path") ?? "";
  const empty: ScanSuggestionsResult = { files: [], commands: [] };
  if (!rawPath) return json(empty);
  const dirPath = expandTilde(rawPath);
  if (!existsSync(dirPath)) return json(empty);
  // The init hook runs with this PATH (the `hookEnv` passed to wt).
  return json(await scanSetupSuggestions(dirPath, buildSpawnEnv().PATH ?? ""));
}

// POST /api/projects/create — create a brand new project
async function handleCreateProject(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const name = requireString(body, "name");
  const location = requireString(body, "location");
  const setup = requireSetup(body);
  const copyFiles = parseStringArray(body, "copyFiles");
  const setupCommands = parseStringArray(body, "setupCommands");
  const copyFilesError = copyFilesValidationResponse(copyFiles);
  if (copyFilesError) return copyFilesError;

  if (name.includes("/") || name.includes("\\") || name === ".." || name === ".") {
    return error("Invalid project name", 400);
  }

  const projectDir = join(expandTilde(location), name);

  if (existsSync(projectDir)) {
    return error(`Directory already exists: ${projectDir}`, 400);
  }

  mkdirSync(projectDir, { recursive: true });

  const setupResults: InitResult[] = [];
  // Everything in a project created from scratch is the user's, so its repository starts trusted.
  if (setup === "single") {
    const result = measureSpawn("git init", () =>
      Bun.spawnSync(["git", "init", "--initial-branch=main"], { cwd: projectDir }),
    );
    if (result.exitCode !== 0) return error("git init failed", 500);
    setRepoTrusted(projectDir, true);
  } else {
    await initBareRepo(projectDir, "main");
    await createInitialCommit(projectDir);
    await ensureWorktreesDir(projectDir);
    await writeInitHook(projectDir, copyFiles, setupCommands);
    setupResults.push(await turnOnWorktreeMetadata(projectDir));

    try {
      await addFirstWorktreeOfNewRepo(
        { name: "main", branch: "main", repoPath: projectDir },
        wtProgress,
      );
    } catch (err) {
      return error(describeError(err, "Failed to create initial worktree"), 500);
    }
  }

  const project = await projectStore.addProject(projectDir, name);
  try {
    await ctx.initializeProject(project.path);
  } catch (err) {
    await projectStore.removeProject(project.id);
    return error(err instanceof Error ? err.message : "Failed to initialize project", 500);
  }

  ctx.broadcastAll(worktreesChangedMessage(project.path));
  return json(withSetupOutcome(project, setupResults));
}

/**
 * Turn on worktree metadata in a multi-workspace project the wizard set up, so its worktrees can
 * nest and have titles from the start. Before the first worktree is added, it gets its id then.
 */
async function turnOnWorktreeMetadata(repoPath: string): Promise<InitResult> {
  return applyInitActions(repoPath, [METADATA_ON_ACTION], wtProgress);
}

// POST /api/projects/clone — clone a remote repo
async function handleCloneProject(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const url = requireString(body, "url");
  const destination = requireString(body, "destination");
  const setup = requireSetup(body);
  const copyFiles = parseStringArray(body, "copyFiles");
  const setupCommands = parseStringArray(body, "setupCommands");
  const copyFilesError = copyFilesValidationResponse(copyFiles);
  if (copyFilesError) return copyFilesError;

  try {
    validateCloneUrl(url);
  } catch (err) {
    return error(describeError(err, "Invalid clone URL"), 400);
  }
  const destDir = expandTilde(destination);
  mkdirSync(destDir, { recursive: true });

  if (setup === "single") {
    const repoName = repoNameFromUrl(url);
    const clonedPath = join(destDir, repoName);
    const result = measureSpawn("git clone", () =>
      Bun.spawnSync(["git", "clone", "--", url, clonedPath]),
    );
    if (result.exitCode !== 0) {
      return error(`git clone failed: ${result.stderr.toString()}`, 500);
    }

    const project = await projectStore.addProject(clonedPath);
    try {
      await ctx.initializeProject(project.path);
    } catch (err) {
      await projectStore.removeProject(project.id);
      return error(err instanceof Error ? err.message : "Failed to initialize", 500);
    }
    ctx.broadcastAll(worktreesChangedMessage(project.path));
    return json(project);
  }

  // Multi-workspace: a bare clone set up the way `wt init <url>` does it, with worktree metadata on.
  // The default branch's worktree comes after the hook is written, so the hook runs in it (when
  // trusted).
  const repoName = repoNameFromUrl(url);
  const bareDir = join(destDir, repoName);
  let cloned: InitResult;
  try {
    cloned = await cloneRepository(
      { url, cwd: destDir, dir: repoName, apply: ["fetch-refspec"] },
      wtProgress,
    );
  } catch (err) {
    return error(describeError(err, "Failed to clone"), 500);
  }

  await ensureWorktreesDir(bareDir);
  await writeInitHook(bareDir, copyFiles, setupCommands);
  const mainWorktree = await applyInitActions(
    bareDir,
    [METADATA_ON_ACTION, "main-worktree"],
    wtProgress,
  );

  const project = await projectStore.addProject(bareDir, repoName);
  try {
    await ctx.initializeProject(project.path);
  } catch (err) {
    await projectStore.removeProject(project.id);
    return error(err instanceof Error ? err.message : "Failed to initialize", 500);
  }
  ctx.broadcastAll(worktreesChangedMessage(project.path));
  return json(withSetupOutcome(project, [cloned, mainWorktree]));
}

// POST /api/projects/init — initialize git in an existing non-repo folder
async function handleInitProject(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const path = requireString(body, "path");
  const name = typeof body.name === "string" ? body.name : undefined;
  const setup = requireSetup(body);
  const copyFiles = parseStringArray(body, "copyFiles");
  const setupCommands = parseStringArray(body, "setupCommands");
  const copyFilesError = copyFilesValidationResponse(copyFiles);
  if (copyFilesError) return copyFilesError;

  const dirPath = expandTilde(path);

  if (!existsSync(dirPath)) {
    return error("Path does not exist", 400);
  }
  if (hasGitEntry(dirPath)) return error(INIT_OVER_GIT_ENTRY, 400);

  let firstWorktree: AddResult | undefined;
  const setupResults: InitResult[] = [];
  if (setup === "single") {
    const result = measureSpawn("git init", () =>
      Bun.spawnSync(["git", "init", "--initial-branch=main"], { cwd: dirPath }),
    );
    if (result.exitCode !== 0) return error("git init failed", 500);
  } else {
    // For non-empty directories: init as regular repo first, then convert to bare.
    // This preserves existing files in a worktree instead of scattering bare repo
    // files among them.
    const entries = readdirSync(dirPath);
    const hasFiles = entries.some((e) => !e.startsWith("."));

    if (hasFiles) {
      const initResult = measureSpawn("git init", () =>
        Bun.spawnSync(["git", "init", "--initial-branch=main"], { cwd: dirPath }),
      );
      if (initResult.exitCode !== 0) return error("git init failed", 500);
      const addResult = measureSpawn("git add", () =>
        Bun.spawnSync(["git", "add", "."], { cwd: dirPath }),
      );
      if (addResult.exitCode !== 0) return error("git add failed", 500);
      const commitResult = measureSpawn("git commit", () =>
        Bun.spawnSync(["git", "commit", "-m", "Initial commit"], { cwd: dirPath }),
      );
      if (commitResult.exitCode !== 0) {
        return error(`git commit failed: ${commitResult.stderr.toString()}`, 500);
      }
      await transformToBare(dirPath, "main");
    } else {
      await initBareRepo(dirPath, "main");
      await createInitialCommit(dirPath);
      await ensureWorktreesDir(dirPath);
    }

    await writeInitHook(dirPath, copyFiles, setupCommands);
    setupResults.push(await turnOnWorktreeMetadata(dirPath));

    const hasMain = (await listManagedWorktrees(dirPath)).some((wt) => wt.name === "main");
    if (!hasMain) {
      try {
        firstWorktree = await addWorktree(
          { name: "main", branch: "main", repoPath: dirPath },
          wtProgress,
        );
      } catch (err) {
        return error(describeError(err, "Failed to create initial worktree"), 500);
      }
    }
  }

  const project = await projectStore.addProject(dirPath, name);
  try {
    await ctx.initializeProject(project.path);
  } catch (err) {
    await projectStore.removeProject(project.id);
    return error(err instanceof Error ? err.message : "Failed to initialize", 500);
  }
  ctx.broadcastAll(worktreesChangedMessage(project.path));
  return json(withSetupOutcome(project, setupResults, firstWorktree));
}

// POST /api/projects/convert — convert regular repo to bare+wt
async function handleConvertProject(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const path = requireString(body, "path");
  const copyFiles = parseStringArray(body, "copyFiles");
  const setupCommands = parseStringArray(body, "setupCommands");
  const copyFilesError = copyFilesValidationResponse(copyFiles);
  if (copyFilesError) return copyFilesError;

  const dirPath = expandTilde(path);

  const repoType = await detectRepoType(dirPath);
  if (repoType !== "regular") {
    return error("Path is not a regular git repository", 400);
  }

  const dirty = await hasUncommittedChanges(dirPath);
  if (dirty) {
    return error("Repository has uncommitted changes. Commit or stash them first.", 400);
  }

  let currentBranch: string;
  try {
    currentBranch = await getCurrentBranch(dirPath);
  } catch {
    return error(
      "Cannot convert a repository while HEAD is detached. Check out a branch first.",
      400,
    );
  }

  try {
    await assertCanTransformToBare(dirPath, currentBranch);
  } catch (err) {
    return error(describeError(err, "Repository cannot be converted"), 400);
  }

  // Teardown only after every non-mutating conversion preflight has passed.
  ctx.teardownProject(dirPath);

  let metadata: InitResult;
  try {
    await transformToBare(dirPath, currentBranch);
    await writeInitHook(dirPath, copyFiles, setupCommands);
    metadata = await turnOnWorktreeMetadata(dirPath);
  } catch (err) {
    try {
      await ctx.initializeProject(dirPath);
    } catch (restoreError) {
      wtLog.error("Failed to restore project after conversion failure", {
        error: restoreError,
        conversionError: describeError(err, "Repository conversion failed"),
        projectPath: dirPath,
      });
    }
    return error(describeError(err, "Failed to convert repository"), 500);
  }

  // Re-add and re-initialize the project
  const project = await projectStore.addProject(dirPath);
  try {
    await ctx.initializeProject(project.path);
  } catch (err) {
    await projectStore.removeProject(project.id);
    return error(err instanceof Error ? err.message : "Failed to initialize", 500);
  }
  ctx.broadcastAll(worktreesChangedMessage(project.path));
  return json(withSetupOutcome(project, [metadata]));
}

/** Repo-root directory holding local-only files copied into new worktrees. */
const LOCAL_RES_DIR = ".wt-local-res";

/**
 * Write the repo-root `init.wt.sh` hook that bootstraps every new worktree:
 * copies local-only files from `.wt-local-res` and runs the setup commands.
 * No-op when there is nothing to do.
 */
export async function writeInitHook(
  repoDir: string,
  copyFiles: string[],
  setupCommands: string[],
): Promise<void> {
  const commands = setupCommands.map((cmd) => cmd.replaceAll("\n", " ").trim()).filter(Boolean);
  if (copyFiles.length === 0 && commands.length === 0) return;

  validateCopyFiles(copyFiles);

  const lines = [
    "#!/usr/bin/env bash",
    "set -euo pipefail",
    "# Generated by loxel. Runs in the new worktree after `wt add`.",
    "# $WT_ROOT is the repo root; local-only files live there.",
  ];

  if (copyFiles.length > 0) {
    // Seed placeholders so the user has an obvious place to put the real files.
    const localResDir = join(repoDir, LOCAL_RES_DIR);
    mkdirSync(localResDir, { recursive: true });
    for (const file of copyFiles) {
      const filePath = join(localResDir, file);
      mkdirSync(join(filePath, ".."), { recursive: true });
      if (!existsSync(filePath)) await Bun.write(filePath, "");
    }

    lines.push("");
    for (const file of copyFiles) {
      const quoted = shellQuote(file);
      lines.push(`mkdir -p "$(dirname ${quoted})"`);
      lines.push(`cp -R "$WT_ROOT/${LOCAL_RES_DIR}/"${quoted} ${quoted}`);
    }
  }

  if (commands.length > 0) {
    lines.push("");
    // Python installers (poetry, pdm, pipenv, `uv pip`) target an active virtual environment,
    // and its `bin` shadows the real tools: both would be another checkout's when `wt add` runs
    // from one of its terminals.
    lines.push(
      'if [[ -n "${VIRTUAL_ENV:-}" ]]; then',
      '  venv_bin=":$VIRTUAL_ENV/bin:"',
      '  PATH=":$PATH:"',
      '  while [[ "$PATH" == *"$venv_bin"* ]]; do PATH=${PATH//"$venv_bin"/:}; done',
      "  PATH=${PATH#:}; PATH=${PATH%:}",
      "  unset VIRTUAL_ENV venv_bin",
      "fi",
    );
    lines.push(...commands);
  }

  const hookPath = join(repoDir, HOOK_INIT);
  await Bun.write(hookPath, `${lines.join("\n")}\n`);
  chmodSync(hookPath, 0o755);
}

// GET /api/projects
async function handleGetProjects(_req: Request, ctx: RouteContext): Promise<Response> {
  const data = await projectStore.loadProjects();
  const enriched = await Promise.all(
    data.projects.map(async (p) => {
      const project = ctx.getProject(p.path);
      if (!project) {
        return { ...p, worktrees: [], worktreesDir: null, worktreeMetadata: false };
      }
      const { worktrees, worktreeMetadata } = await projectWorktreesResponse(project.cwd);
      return {
        ...p,
        isBare: project.isBare,
        worktreesDir: project.worktreesDir,
        worktrees,
        worktreeMetadata,
      };
    }),
  );
  const response: ProjectsResponse = {
    projects: enriched,
    homeDir: homedir(),
    homeDraftsDir: ctx.homeDrafts.dir,
  };
  return json(response);
}

// POST /api/projects — add a new project and initialize its server state
async function handleAddProject(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const path = expandTilde(requireString(body, "path"));
  const name = typeof body.name === "string" ? body.name : undefined;
  let apply: InitActionId[];
  try {
    apply = parseInitActions(body);
  } catch (err) {
    return error(describeError(err, "Invalid setup actions"), 400);
  }

  // The chosen `wt init` fixes run before the project is initialized, so it starts set up.
  const setup: InitResult[] = [];
  if (apply.length > 0) {
    wtLog.info("Applying repository setup", { path, apply });
    try {
      setup.push(await applyInitActions(path, apply, wtProgress));
    } catch (err) {
      return error(describeError(err, "Failed to set up the repository"), 500);
    }
  }

  const project = await projectStore.addProject(path, name);

  // Start the project's repo watcher immediately if not already initialized
  if (!ctx.getProject(project.path)) {
    try {
      await ctx.initializeProject(project.path);
    } catch (err) {
      // Rollback: remove from projects.json since init failed
      await projectStore.removeProject(project.id);
      const message = err instanceof Error ? err.message : "Failed to initialize project";
      return error(message, 500);
    }
  }

  // Project add is a list-level event: broadcast to all clients. A brand-new
  // project has no wtResources entries yet, so broadcastToProject would be a
  // no-op and the UI would not refresh.
  ctx.broadcastAll(worktreesChangedMessage(project.path));
  return json(withSetupOutcome(project, setup));
}

// Project routes that require :id path parameter
async function handleProjectByIdRequest(
  req: Request,
  ctx: RouteContext,
  id: string,
): Promise<Response> {
  if (req.method === "DELETE") {
    const data = await projectStore.loadProjects();
    const project = data.projects.find((p) => p.id === id);
    if (!project) return error("Project not found", 404);

    // Teardown project server state (watcher, ReviewDb)
    ctx.teardownProject(project.path);

    // Remove from persistence
    await projectStore.removeProject(id);

    // Project delete is a list-level event: broadcast to all clients.
    // teardownProject has already wiped wtResources for this project, so
    // broadcastToProject would reach zero subscribers.
    ctx.broadcastAll(worktreesChangedMessage(project.path));
    return json({ success: true });
  }

  if (req.method === "PATCH") {
    const body = await parseBody(req);
    const name = typeof body.name === "string" ? body.name : undefined;
    const updated = await projectStore.updateProject(id, { name });
    return json(updated);
  }

  return error("Method not allowed", 405);
}

// POST /api/projects/:id/delete — remove project from loxel AND delete from disk
async function handleDeleteProjectFromDisk(
  req: Request,
  ctx: RouteContext,
  id: string,
): Promise<Response> {
  if (req.method !== "POST") return error("Method not allowed", 405);

  const data = await projectStore.loadProjects();
  const project = data.projects.find((p) => p.id === id);
  if (!project) return error("Project not found", 404);

  ctx.teardownProject(project.path);

  if (existsSync(project.path)) {
    await rm(project.path, { recursive: true, force: true });
  }

  await projectStore.removeProject(id);
  ctx.broadcastAll(worktreesChangedMessage(project.path));
  return json({ success: true });
}

// GET /api/projects/:id/worktrees
async function handleProjectWorktrees(projectPath: string): Promise<Response> {
  return json(await projectWorktreesResponse(projectPath));
}

// ---------------------------------------------------------------------------
// Worktree CRUD routes (project from body param)
// ---------------------------------------------------------------------------

// POST /api/worktree/plan-add
async function handlePlanAddWorktree(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const projectPath = requireString(body, "projectPath");
  const project = ctx.getProject(projectPath);
  if (!project) return error("Project not found", 404);
  const name = requireString(body, "name");

  try {
    const plan: AddPlan = await planAdd({ name, repoPath: project.cwd });
    return json(plan);
  } catch (err) {
    return error(describeError(err, "Failed to plan worktree creation"));
  }
}

// POST /api/worktree/plan-base — where a new worktree would start, for the New worktree dialog
async function handlePlanWorktreeBase(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const project = ctx.getProject(requireString(body, "projectPath"));
  if (!project) return error("Project not found", 404);
  const parentPath = typeof body.parentPath === "string" ? body.parentPath : undefined;

  try {
    const parentCommit = parentPath ? await worktreeCommit(project.cwd, parentPath) : undefined;
    return json(await planWorktreeBase(project.cwd, parentCommit));
  } catch (err) {
    return error(describeError(err, "Failed to plan the worktree's base"));
  }
}

// POST /api/worktree/create
async function handleCreateWorktree(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const projectPath = requireString(body, "projectPath");
  const project = ctx.getProject(projectPath);
  if (!project) return error("Project not found", 404);
  const name = requireString(body, "name");
  const branch = typeof body.branch === "string" ? body.branch : undefined;
  const branchResolution =
    body.branchResolution === "use-existing" || body.branchResolution === "delete-and-create"
      ? body.branchResolution
      : undefined;
  // A child worktree is nested under its parent and, with `fromParent`, branches from its commit.
  const parentPath = typeof body.parentPath === "string" ? body.parentPath : undefined;
  const fromParent = body.fromParent === true;
  const title = typeof body.title === "string" ? body.title : undefined;

  wtLog.info(`Creating worktree '${name}'`, { branch, branchResolution, parentPath, fromParent });
  try {
    const child = parentPath
      ? await childWorktreeOptions(project.cwd, parentPath, { fromParent })
      : undefined;
    // A new branch from the remote default starts from it as it is now, not as last fetched.
    const checksOutExisting = branch !== undefined || branchResolution === "use-existing";
    if (!child?.base && !checksOutExisting) await fetchRemoteDefault(project.cwd);
    const meta = { ...child?.meta, ...titleMeta(title) };
    const result = await addWorktree(
      {
        name,
        branch,
        branchResolution,
        repoPath: project.cwd,
        ...(child ? { base: child.base } : {}),
        ...(Object.keys(meta).length > 0 ? { meta } : {}),
      },
      wtProgress,
    );
    wtLog.info(`Worktree '${name}' created`, { path: result.path, branch: result.branch });
    ctx.broadcastAll(worktreesChangedMessage(project.cwd));
    return json(result);
  } catch (err) {
    wtLog.error(`Failed to create worktree '${name}'`, { error: err });
    return error(describeError(err, "Failed to create worktree"));
  }
}

// POST /api/worktree/run-init-hook — run the init.wt.sh its creation held back, once trusted
async function handleRunInitHook(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const project = ctx.getProject(requireString(body, "projectPath"));
  if (!project) return error("Project not found", 404);
  const wtPath = requireString(body, "path");
  await git.validateWorktreePath(wtPath, project.cwd);
  const name = getWorktreeName(wtPath, project.worktreesDir);

  wtLog.info(`Running ${HOOK_INIT} in '${name}'`);
  try {
    const hookRan = await runHeldInitHook(
      { name, repoPath: project.cwd, worktreePath: wtPath },
      wtProgress,
    );
    return json({ hookRan });
  } catch (err) {
    wtLog.error(`Failed to run ${HOOK_INIT} in '${name}'`, { error: err });
    return error(describeError(err, `Failed to run ${HOOK_INIT}`));
  }
}

/** A string, null, or absent (undefined); anything else is a bad request. */
function optionalNullableString(
  body: Record<string, unknown>,
  field: string,
): string | null | undefined {
  const value = body[field];
  if (value === undefined || value === null || typeof value === "string") return value;
  throw new Error(`${field} must be a string or null`);
}

// POST /api/worktree/meta — nest a worktree under another (or un-nest it) and set its title
async function handleUpdateWorktreeMeta(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const projectPath = requireString(body, "projectPath");
  const project = ctx.getProject(projectPath);
  if (!project) return error("Project not found", 404);
  const wtPath = requireString(body, "path");
  const update: WorktreeMetaUpdate = {
    parentPath: optionalNullableString(body, "parentPath"),
    title: optionalNullableString(body, "title"),
  };

  try {
    await updateWorktreeMeta(project.cwd, wtPath, update);
    ctx.broadcastAll(worktreesChangedMessage(project.cwd));
    return json({ success: true });
  } catch (err) {
    wtLog.error("Failed to update worktree metadata", { path: wtPath, error: err });
    return error(describeError(err, "Failed to update the worktree"));
  }
}

// POST /api/worktree/plan-enable-metadata — what turning on worktree metadata changes
async function handlePlanEnableWorktreeMetadata(
  req: Request,
  ctx: RouteContext,
): Promise<Response> {
  const body = await parseBody(req);
  const project = ctx.getProject(requireString(body, "projectPath"));
  if (!project) return error("Project not found", 404);

  try {
    const plan = await planInit(project.cwd);
    const action = plan.actions.find((candidate) => candidate.id === METADATA_ON_ACTION) ?? null;
    return json({ action });
  } catch (err) {
    return error(describeError(err, "Failed to inspect the repository"));
  }
}

// POST /api/worktree/enable-metadata — `wt init --worktree-metadata on`, and nothing else
async function handleEnableWorktreeMetadata(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const project = ctx.getProject(requireString(body, "projectPath"));
  if (!project) return error("Project not found", 404);

  wtLog.info("Turning on worktree metadata", { project: project.cwd });
  try {
    const result = await applyInitActions(project.cwd, [METADATA_ON_ACTION], wtProgress);
    const outcome = result.outcomes.find((candidate) => candidate.id === METADATA_ON_ACTION);
    if (outcome?.status === "failed") {
      return error(outcome.error ?? "Failed to turn on worktree metadata", 500);
    }
    ctx.broadcastAll(worktreesChangedMessage(project.cwd));
    return json({ status: outcome?.status ?? "not-needed" });
  } catch (err) {
    wtLog.error("Failed to turn on worktree metadata", { error: err });
    return error(describeError(err, "Failed to turn on worktree metadata"), 500);
  }
}

// POST /api/worktree/plan-remove
async function handlePlanRemoveWorktree(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const projectPath = requireString(body, "projectPath");
  const project = ctx.getProject(projectPath);
  if (!project) return error("Project not found", 404);
  // Client sends the worktree path — extract the wt directory name relative to worktreesDir
  const wtPath = requireString(body, "path");
  await git.validateWorktreePath(wtPath, project.cwd);
  const name = getWorktreeName(wtPath, project.worktreesDir);

  try {
    const plan: RemovePlan = await planRemove({ name, repoPath: project.cwd });
    if (resolve(plan.worktreePath) !== resolve(wtPath)) {
      return error("Worktree path did not resolve to the requested worktree", 400);
    }
    const { descendants } = nestedBelow(await listProjectWorktrees(project.cwd), plan.worktreePath);
    const nested: NestedWorktreePlan[] = await Promise.all(
      descendants.map(async (wt) => ({
        path: wt.path,
        dirty: (await planRemove({ name: wt.wtName, repoPath: project.cwd })).dirty,
      })),
    );
    const response: WorktreeRemovePlan = {
      ...plan,
      nested,
      cleanHookHeld: isCleanHookHeld(plan.worktreePath, plan.hasHook),
    };
    return json(response);
  } catch (err) {
    return error(describeError(err, "Failed to inspect worktree"));
  }
}

/**
 * Remove one worktree with its watchers suspended, then release everything Loxel kept for it.
 * On failure the watchers resume and the error is rethrown.
 */
async function removeOneWorktree(
  ctx: RouteContext,
  project: ProjectState,
  wtPath: string,
  options: { deleteBranch: boolean; force: boolean },
): Promise<RemoveResult> {
  const name = getWorktreeName(wtPath, project.worktreesDir);
  wtLog.info(`Removing worktree '${name}'`, options);
  const resumeWatchers = await ctx.suspendWorktreeWatchers(wtPath);
  try {
    const result = await removeWorktree(
      {
        name,
        deleteBranch: options.deleteBranch,
        // Design decision: checking "Also delete branch" is the confirmation, so skip git's
        // merged check. It compares commit IDs and refuses squash-merged branches whose content
        // is on main. This also deletes a branch whose commits were never pushed or merged; that
        // is intended, not an oversight. The branch is only deleted after the worktree is, and a
        // dirty worktree needs `force`.
        forceBranch: options.deleteBranch,
        force: options.force,
        repoPath: project.cwd,
        expectedPath: wtPath,
      },
      wtProgress,
    );
    wtLog.info(`Worktree '${name}' removed`, { branchDeleted: result.branchDeleted });
    // Only now: a removal that fails, or a clean hook still running, leaves the terminals alone.
    ctx.completeWorktreeRemoval(wtPath);
    return result;
  } catch (err) {
    try {
      await resumeWatchers();
    } catch (resumeError) {
      wtLog.error(`Failed to resume watchers for '${name}'`, { error: resumeError });
    }
    wtLog.error(`Failed to remove worktree '${name}'`, { error: err });
    throw err;
  }
}

// POST /api/worktree/remove
async function handleRemoveWorktree(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const projectPath = requireString(body, "projectPath");
  const project = ctx.getProject(projectPath);
  if (!project) return error("Project not found", 404);

  const wtPath = requireString(body, "path");
  await git.validateWorktreePath(wtPath, project.cwd);
  const options = {
    deleteBranch: typeof body.deleteBranch === "boolean" ? body.deleteBranch : false,
    force: typeof body.force === "boolean" ? body.force : false,
  };
  const nestedRemoval: NestedRemoval = body.nested === "remove" ? "remove" : "move-up";
  // The nested worktrees the user saw in the plan: one nested since then is not removed
  // with `force` it was never confirmed for (it shows at the top level once its parent is gone).
  const confirmedNested = new Set(
    nestedRemoval === "remove" ? requireStringArray(body, "nestedPaths") : [],
  );
  const { parent, children, descendants } = nestedBelow(
    await listProjectWorktrees(project.cwd),
    resolve(wtPath),
  );

  let branchesDeleted = true;
  try {
    if (nestedRemoval === "remove") {
      // Deepest first, so no worktree is ever left nested under one that is gone.
      for (const wt of descendants.toReversed()) {
        if (!confirmedNested.has(wt.path)) continue;
        const result = await removeOneWorktree(ctx, project, wt.path, options);
        branchesDeleted &&= result.branchDeleted;
      }
    }
    const result = await removeOneWorktree(ctx, project, wtPath, options);
    const branchDeleted = result.branchDeleted && branchesDeleted;
    const unmoved =
      nestedRemoval === "move-up" ? await moveChildrenUp(project.cwd, children, parent) : [];
    const response: WorktreeRemoveResult = {
      ...result,
      branchDeleted,
      ...(unmoved.length > 0
        ? {
            warning: `The worktree was removed, but ${unmoved.join(", ")} could not be moved up and now ${unmoved.length === 1 ? "shows" : "show"} at the top level.`,
          }
        : {}),
    };
    return json(response);
  } catch (err) {
    return error(describeError(err, "Failed to remove worktree"));
  } finally {
    ctx.broadcastAll(worktreesChangedMessage(project.cwd));
  }
}

/**
 * Nest the children of a removed worktree under its parent. Without one they are already shown
 * at the top level (their parent id matches no worktree), but the stale link is cleared too.
 * Returns the names of the children that could not be moved.
 */
async function moveChildrenUp(
  projectPath: string,
  children: readonly ProjectWorktree[],
  parent: ProjectWorktree | null,
): Promise<string[]> {
  const failed: string[] = [];
  for (const child of children) {
    try {
      await updateWorktreeMeta(projectPath, child.path, { parentPath: parent?.path ?? null });
    } catch (err) {
      wtLog.warn("Failed to move a nested worktree up", { path: child.path, error: err });
      failed.push(child.wtName);
    }
  }
  return failed;
}

// ---------------------------------------------------------------------------
// Server logs
// ---------------------------------------------------------------------------

// POST /api/log — ingest a frontend log entry into the server logger pipeline
async function handleLogIngest(req: Request): Promise<Response> {
  const body = (await req.json()) as Record<string, unknown>;
  const level = typeof body.level === "string" ? body.level : undefined;
  const cat = typeof body.cat === "string" ? body.cat : undefined;
  const msg = typeof body.msg === "string" ? body.msg : undefined;

  if (!level || !cat || !msg) return error("Missing required fields: level, cat, msg");
  if (!(level in LOG_LEVEL_PRIORITY)) return error(`Invalid level: ${level}`);
  if (!isLogCategory(cat)) return error(`Invalid category: ${cat}`);

  const ctx =
    typeof body.ctx === "object" && body.ctx !== null
      ? (body.ctx as Record<string, unknown>)
      : undefined;
  logger.ingest(level as LogLevel, cat, msg, ctx);
  return json({ ok: true });
}

// GET /api/logs — server log history from in-memory ring buffer
function handleLogs(req: Request, _ctx: RouteContext): Response {
  const url = new URL(req.url);
  const before = parseInt(url.searchParams.get("before") ?? "", 10) || undefined;
  const limit = Math.min(parseInt(url.searchParams.get("limit") ?? "200", 10), 500);
  const { entries, hasMore } = logger.getHistory(before, limit);
  return json({ entries, hasMore });
}

// ---------------------------------------------------------------------------
// Schema resolution routes
// ---------------------------------------------------------------------------

/**
 * The schema URL a language server fetches itself: HTTP(S) and other URLs as they are, an absolute
 * local path as a `file://` URL. Other relative paths are passed on unchanged.
 */
function languageServerSchemaUrl(url: string): string {
  return url.startsWith("/") ? pathToFileURL(url).href : url;
}

/** Add `glob` to the globs mapped to `url`. */
function addSchemaGlob(map: Record<string, string[]>, url: string, glob: string): void {
  const existing = map[url];
  if (existing) existing.push(glob);
  else map[url] = [glob];
}

// GET /api/schemas/resolve?url=<urlOrPath>&baseDir=<dir>
async function handleSchemaResolve(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const schemaUrl = url.searchParams.get("url");
  if (!schemaUrl) return error("Missing url parameter");

  const baseDir = url.searchParams.get("baseDir") ?? undefined;
  if (isRemoteSchemaUrl(schemaUrl) && ctx.schemaConsent.request(schemaUrl) !== "allowed") {
    return json(null);
  }
  const schema = await ctx.resolveSchema(schemaUrl, baseDir);
  if (schema === null) return error("Failed to resolve schema", 404);
  return json(schema);
}

// POST /api/schemas/ensure — download schemas that open files name or match, when allowed
async function handleSchemaEnsure(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  if (!Array.isArray(body.urls)) return error("urls must be an array");
  const urls = body.urls.filter((url): url is string => typeof url === "string");
  void ctx.ensureSchemas(urls.filter(isRemoteSchemaUrl));
  return json({ ok: true });
}

// POST /api/schemas/consent — record, change or forget the decision on one schema URL
async function handleSchemaConsent(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const { url, decision } = body;
  if (typeof url !== "string") return error("url must be a string");
  if (decision !== "trust" && decision !== "deny" && decision !== null) {
    return error('decision must be "trust", "deny" or null');
  }
  ctx.schemaConsent.decide(url, decision);
  return json({ ok: true });
}

// POST /api/schemas/never-fetch — the "Never ask" switch
async function handleSchemaNeverFetch(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  if (typeof body.neverFetch !== "boolean") return error("neverFetch must be a boolean");
  ctx.schemaConsent.setNeverFetch(body.neverFetch);
  return json({ ok: true });
}

// POST /api/schemas/sync — take the configured schemas, update the YAML and TOML language servers
async function handleSchemaSync(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const schemas = body.schemas;
  if (!Array.isArray(schemas)) return error("schemas must be an array");

  // Nothing is downloaded here: a schema is fetched when an open file first matches its glob.
  const configuredUrls: string[] = [];
  const yamlMap: Record<string, string[]> = {};
  const tomlMap: Record<string, string[]> = {};

  for (const entry of schemas) {
    if (typeof entry !== "object" || entry === null) continue;
    const { glob, exclude: rawExclude, url } = entry as Record<string, unknown>;
    if (typeof glob !== "string" || typeof url !== "string") continue;
    const exclude = typeof rawExclude === "string" ? rawExclude : undefined;

    const languages = classifySchemaGlob(glob);
    configuredUrls.push(url);
    // yaml.schemas holds one pattern list per URL, so an exclusion applies to every glob mapped to
    // the same URL.
    if (languages.yaml) {
      for (const pattern of schemaFilePatterns({ glob, exclude })) {
        addSchemaGlob(yamlMap, languageServerSchemaUrl(url), pattern);
      }
    }
    if (languages.toml) addSchemaGlob(tomlMap, languageServerSchemaUrl(url), glob);
  }

  ctx.schemaConsent.setConfigured(configuredUrls);
  ctx.updateYamlSchemas(yamlMap);
  ctx.updateTomlSchemas(tomlMap);
  return json({ synced: true });
}

// ---------------------------------------------------------------------------
// Version route
// ---------------------------------------------------------------------------

// GET /api/session
/**
 * Answers a request that carries the app's session secret; the admission check answers one without
 * it `401` (request-origin.ts). A window asks when its socket cannot connect, since a refused
 * WebSocket upgrade does not say why.
 */
function handleGetSession(): Response {
  return new Response(null, { status: 204 });
}

// GET /api/version
function handleGetVersion(_req: Request, ctx: RouteContext): Response {
  return json(versionInfo(ctx.isShuttingDown()));
}

/**
 * What `GET /api/version` answers. serverId and bootEpoch: which server this is and which run of
 * it (see `ServerIdentity`). appOwned: started by the desktop app, so it exits with that app.
 * shuttingDown: about to exit, so clients wait for its replacement instead of using it (see
 * SHARED_SERVER.md).
 */
export function versionInfo(shuttingDown: boolean) {
  return {
    version: getCurrentVersion(),
    ...serverIdentity,
    isDev: config.isDev,
    appOwned: config.parentPid !== null,
    shuttingDown,
  };
}

// ---------------------------------------------------------------------------
// Others section: folders outside every project
// ---------------------------------------------------------------------------

/**
 * Expand a leading `~/` (terminal output and shells use it) and resolve symlinks, so the same
 * folder reached through `/tmp` and `/private/tmp` (or a symlink) gets one path. Null if missing.
 */
async function canonicalPath(rawPath: string): Promise<string | null> {
  const expanded = rawPath.startsWith("~/") ? join(homedir(), rawPath.slice(2)) : rawPath;
  return realpath(resolve(expanded)).catch(() => null);
}

// GET /api/terminals[?programs] — the running terminals, for the update warning, the confirmations
// before an update install and a quit, and terminal tabs.
// Foreground program names are private to the user: the request origin checks in server.ts keep
// other sites from reading them, like every route here.
async function handleListTerminals(req: Request, ctx: RouteContext): Promise<Response> {
  const programs = new URL(req.url).searchParams.has("programs");
  return json(await ctx.listTerminals({ programs }));
}

// POST /api/terminals/frozen { id, isFrozen } — freeze everything in a terminal, or resume it
async function handleSetTerminalFrozen(req: Request, ctx: RouteContext): Promise<Response> {
  const body = SetTerminalFrozenBodySchema.safeParse(await parseBody(req));
  if (!body.success) return error(`Invalid terminal: ${body.error.issues[0]?.message}`, 400);
  const refusal = ctx.setTerminalFrozen(body.data.id, body.data.isFrozen);
  if (refusal === "runs_loxel") return error("Loxel itself runs in this terminal", 409);
  if (refusal === "not_running") return error("This terminal is not running", 404);
  return json({ ok: true });
}

// GET /api/resource-usage — CPU and memory of the processes Loxel runs. Command lines are private to
// the user, as in handleListTerminals.
async function handleResourceUsage(_req: Request, ctx: RouteContext): Promise<Response> {
  return json(await ctx.resourceMonitor.usage());
}

// GET /api/resource-history — what Loxel and the computer used over time
async function handleResourceHistory(_req: Request, ctx: RouteContext): Promise<Response> {
  return json(ctx.resourceMonitor.history.timeline());
}

// GET /api/resource-history/usage?from=&to= — what used the most between two times, in ms
async function handleResourceHistoryUsage(req: Request, ctx: RouteContext): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const [from, to] = [Number(params.get("from")), Number(params.get("to"))];
  if (!(from > 0 && to > from)) return error("Invalid time range", 400);
  return json(ctx.resourceMonitor.history.usage(from, to));
}

// POST /api/resource-usage/tabs { windowId, worktrees } — all tabs of one window, in one answer. It
// needs no Git, unlike /api/tabs for each worktree.
async function handleListWindowTabs(req: Request, ctx: RouteContext): Promise<Response> {
  const body = ListWindowTabsBodySchema.safeParse(await parseBody(req));
  if (!body.success) return error(`Invalid request: ${body.error.issues[0]?.message}`, 400);
  const { windowId, worktrees } = body.data;
  try {
    return json(await ctx.resourceMonitor.windowTabs(windowId, worktrees));
  } catch (err) {
    return error(err instanceof Error ? err.message : String(err), 504);
  }
}

// POST /api/resource-usage/end { processes } — end processes and everything below them
async function handleEndProcesses(req: Request, ctx: RouteContext): Promise<Response> {
  const body = EndProcessesBodySchema.safeParse(await parseBody(req));
  if (!body.success) return error(`Invalid processes: ${body.error.issues[0]?.message}`, 400);
  return json({ ending: ctx.resourceMonitor.end(body.data.processes) });
}

// POST /api/resource-usage/restart-language-server { name, worktreePath }
async function handleRestartLanguageServer(req: Request, ctx: RouteContext): Promise<Response> {
  const body = RestartLanguageServerBodySchema.safeParse(await parseBody(req));
  if (!body.success) return error(`Invalid server: ${body.error.issues[0]?.message}`, 400);
  const { name, worktreePath } = body.data;
  if (!ctx.resourceMonitor.restartLanguageServer(name, worktreePath))
    return error("No such server", 404);
  return json({ ok: true });
}

// GET /api/path-info?path= — whether a path exists and is a directory (e.g. for terminal links)
async function handlePathInfo(req: Request): Promise<Response> {
  const rawPath = new URL(req.url).searchParams.get("path");
  if (!rawPath) return error("Missing path parameter", 400);
  const path = await canonicalPath(rawPath);
  const stats = path ? await stat(path).catch(() => null) : null;
  if (!path || !stats) return error("Path not found", 404);
  return json({ path, isDir: stats.isDirectory(), size: stats.size, mtimeMs: stats.mtimeMs });
}

// POST /api/external-folders/add { wt, path } — open a folder in the worktree's Others section
async function handleExternalFolderAdd(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const wt = requireString(body, "wt");
  const rawPath = requireString(body, "path");
  if (!isAbsolute(rawPath) && !rawPath.startsWith("~/")) return error("Path must be absolute", 400);
  const resources = ctx.getWorktreeResources(wt);
  if (!resources) return error("Worktree not active", 503);

  const path = await canonicalPath(rawPath);
  const stats = path ? await stat(path).catch(() => null) : null;
  if (!path || !stats) return error(`Folder not found: ${rawPath}`, 404);
  if (!stats.isDirectory()) return error(`Not a folder: ${path}`, 400);
  const conflict = ctx.externalFolderConflict(path);
  if (conflict) return error(conflict, 409);

  const root = await resources.externalFoldersService.add(path);
  // Files opened individually from inside the folder are now listed and watched by it.
  for (const entry of resources.externalFilesService.listFiles()) {
    if (isWithin(entry.path, root)) resources.externalFilesService.removeFile(entry.path);
  }
  return json({ root });
}

// POST /api/external-folders/remove { wt, path } — close a folder in the Others section
async function handleExternalFolderRemove(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const wt = requireString(body, "wt");
  const path = requireString(body, "path");
  const resources = ctx.getWorktreeResources(wt);
  if (!resources) return error("Worktree not active", 503);
  return json({ removed: resources.externalFoldersService.remove(path) });
}

// ---------------------------------------------------------------------------
// Open file, folder or URL (CLI and Finder integration)
// ---------------------------------------------------------------------------

/**
 * Canonicalize the path of a placement's `group` tab like opened files' paths, so it matches the
 * tab's `filePath`; a path where nothing exists is dropped and the tab is matched by title only.
 */
async function canonicalPlacement(
  placement: PanelPlacement | undefined,
): Promise<PanelPlacement | undefined> {
  if (!placement?.group?.path) return placement;
  const { path: rawPath, ...group } = placement.group;
  const path = await canonicalPath(rawPath);
  return { ...placement, group: { ...group, ...(path ? { path } : {}) } };
}

/**
 * The worktree holding `dir`, from its project's current worktree list (so one `wt add` created a
 * moment ago counts), or null when `dir` is in no project's worktree or the list is unavailable.
 */
async function owningWorktree(ctx: RouteContext, dir: string): Promise<string | null> {
  const project = ctx.findProjectForPath(dir);
  if (!project) return null;
  let worktrees: string[];
  try {
    worktrees = (await listProjectWorktrees(project.cwd)).map((wt) => wt.path);
  } catch (err) {
    terminalLog.warn("Could not list a project's worktrees", { project: project.cwd, error: err });
    return null;
  }
  return findTreeRoot(dir, project.isBare ? worktrees : [...worktrees, project.cwd]);
}

// GET /api/worktree/find?id= — the path of the worktree with a `wt-id` in any project, or null.
async function handleFindWorktree(req: Request, ctx: RouteContext): Promise<Response> {
  const id = new URL(req.url).searchParams.get("id");
  if (!id) return error("Missing id parameter", 400);
  const { projects } = await projectStore.loadProjects();
  const paths = await Promise.all(
    projects.map(async ({ path }) => {
      const project = ctx.getProject(path);
      if (!project) return null;
      return findProjectWorktree(project.cwd, id).catch((err: unknown) => {
        wtLog.warn("Could not look for a worktree in a project", { project: path, error: err });
        return null;
      });
    }),
  );
  return json({ path: paths.find((path) => path !== null) ?? null });
}

/** The worktree a request names (any path in it), or null when it names none that exists. */
async function namedWorktree(ctx: RouteContext, path: unknown): Promise<string | null> {
  if (typeof path !== "string") return null;
  const canonical = await canonicalPath(path);
  return canonical ? owningWorktree(ctx, canonical) : null;
}

const NO_WINDOW = "No Loxel window is open";
const NO_WINDOW_FOR_FOLDER = "No Loxel window is open to show the folder in";

/**
 * The reply to an open no window can take. With `queue` (the `loxel` CLI expects no window to come
 * soon) it waits in the open inbox for the next window; without, it is a 503, which the caller
 * retries while Loxel launches.
 */
function openWithoutWindow(
  ctx: RouteContext,
  queue: boolean,
  message: InboxMessage,
  worktreePath: string | null | undefined,
  reply: { warning?: string } = {},
): Response {
  if (!queue) return error(NO_WINDOW, 503);
  const outcome = ctx.queueForWindow(message, worktreePath);
  if (outcome === "full") return inboxFull();
  return outcome === "sent"
    ? json({ ok: true, ...reply })
    : json({ ok: true, queued: true, ...reply }, 202);
}

function inboxFull(): Response {
  return error("Too many opens are waiting for a Loxel window; open one to receive them", 429);
}

const AGENT_TERMINALS_BLOCKED =
  "Loxel's settings do not let coding agents start terminals (Settings > Terminal > When an Agent Starts a Terminal is Never)";

/**
 * The window an open goes to. With focus it is the window in use, which switches to the worktree.
 * Without focus it is the one that has the worktree's tabs.
 */
function windowForOpen(
  ctx: RouteContext,
  worktreePath: string | null,
  focus: unknown,
  windowId: string | null,
): string | null {
  if (focus !== false || worktreePath === null) return windowId;
  return ctx.windowWithTabs(worktreePath, windowId) ?? windowId;
}

/** A terminal to open, resolved from a request: where its shell starts and how its panel opens. */
interface TerminalLaunch extends PanelOpenOptions {
  cwd: string;
  worktreePath: string | null;
  command?: string;
  title?: string;
  /** The agent that asked for it, for its tab's tooltip. */
  origin?: AgentOrigin;
}

/**
 * Open a terminal panel in `window` (the window in use) and start its shell with the command, or,
 * with no window connected, keep the panel in the open inbox for the next one and start the shell
 * anyway.
 */
async function launchTerminal(
  ctx: RouteContext,
  { cwd, worktreePath, command, title, placement, focus, origin }: TerminalLaunch,
  window: ActiveWindow | null,
  windowId: string | null,
): Promise<Response> {
  const terminalId = crypto.randomUUID();
  const target = windowForOpen(ctx, worktreePath, focus, windowId);
  const message: InboxMessage = {
    type: "open_terminal",
    data: {
      terminalId,
      cwd,
      worktreePath,
      ...(title ? { title } : {}),
      ...(placement ? { placement } : {}),
      ...(focus === false ? { focus } : {}),
      ...(origin ? { origin } : {}),
    },
  };
  // Sent, or queued, in the tick that found the window or none: a window that connects while the
  // shell starts gets the inbox with it, and a full inbox starts no shell.
  const outcome = window
    ? ctx.sendToActiveWindow(target, message)
      ? "sent"
      : null
    : ctx.queueForWindow(message, worktreePath);
  if (outcome === null) return error(NO_WINDOW, 503);
  if (outcome === "full") return inboxFull();
  // Started here, not by the panel's attach: the panel may not mount for hours (a background
  // tab, a worktree the user is not on, a window that is not painting, or none connected), and
  // the command must run now. Started in the same tick as the send, so the panel's attach finds
  // it.
  try {
    await ctx.startTerminal({
      id: terminalId,
      cwd,
      ...(worktreePath ? { worktreePath } : {}),
      ...(window ? { windowId: target ?? window.windowId ?? undefined } : {}),
      ...(command ? { command } : {}),
    });
  } catch (err) {
    terminalLog.error("Failed to start terminal", { terminalId, error: err });
    ctx.dropQueuedTerminal(terminalId);
    return error("Failed to start the terminal", 500);
  }
  if (outcome === "sent") return json({ ok: true, terminalId });
  return json({ ok: true, queued: true, terminalId }, 202);
}

/**
 * Keep an agent's terminal for the user to answer, in the window in use, or, with none connected,
 * in the next window to say hello. Nothing starts until they choose Run.
 */
function askForTerminal(
  ctx: RouteContext,
  { origin: _origin, placement, ...request }: TerminalLaunch,
  origin: AgentOrigin,
  window: ActiveWindow | null,
): Response {
  // The answer may come hours later, when the active tab is whatever the user works in then: a
  // `--replace` would close it. The terminal opens beside it instead.
  const { replace: _replace, ...kept } = placement ?? {};
  const ask = ctx.agentTerminals.ask({
    ...request,
    ...(Object.keys(kept).length > 0 ? { placement: kept } : {}),
    origin,
    ...(window?.windowId ? { windowId: window.windowId } : {}),
  });
  if (!ask) {
    return error("Too many agents' terminals are waiting for an answer in Loxel", 429);
  }
  return json({ ok: true, asked: true, ...(window ? {} : { queued: true }) }, 202);
}

// POST /api/agent-terminals/answer — the user's answer to an agent's terminal, from the window
// that asked: `windowId` gets the terminal.
async function handleAgentTerminalAnswer(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  if (typeof body.id !== "string") return error("id must be a string", 400);
  const answer = AgentTerminalAnswerSchema.safeParse(body.answer);
  if (!answer.success) return error('answer must be "run", "always" or "decline"', 400);
  const windowId = typeof body.windowId === "string" ? body.windowId : null;
  // Checked before the request is taken: with no window to open it in, it stays to answer again.
  const window = answer.data === "decline" ? null : ctx.activeWindow(windowId);
  if (answer.data !== "decline" && !window) return error(NO_WINDOW, 503);
  const ask = ctx.agentTerminals.take(body.id);
  if (!ask) return error("This terminal was already answered, or has expired", 404);
  if (!window) return json({ ok: true });
  const response = await launchAsked(ctx, ask, window, windowId);
  if (answer.data !== "always" || !ask.worktreePath || !response.ok) return response;
  // "Always in this worktree": recorded once a terminal ran, and it covers the requests already
  // waiting there too.
  ctx.agentTerminals.runAlways(ask.worktreePath);
  for (const waiting of ctx.agentTerminals.takeWorktree(ask.worktreePath)) {
    const started = await launchAsked(ctx, waiting, window, windowId);
    if (!started.ok) terminalLog.warn("An agent's terminal did not start", { cwd: waiting.cwd });
  }
  return response;
}

/** Open the terminal of an answered request in `window`. */
function launchAsked(
  ctx: RouteContext,
  { id: _id, askedAt: _askedAt, windowId: _askedIn, homeWindowId: _home, ...request }: StoredAsk,
  window: ActiveWindow,
  windowId: string | null,
): Promise<Response> {
  return launchTerminal(ctx, request, window, windowId);
}

// POST /api/agent-terminals/clear-always — ask again in every worktree
function handleClearAgentTerminalWorktrees(_req: Request, ctx: RouteContext): Response {
  ctx.agentTerminals.clearAlways();
  return json({ ok: true });
}

// POST /api/open — open a file, folder, URL or terminal in the appropriate panel (triggered by the
// `loxel` CLI and by files and folders macOS hands to the app)
async function handleOpen(req: Request, ctx: RouteContext): Promise<Response> {
  const body = await parseBody(req);
  const windowId = typeof body.windowId === "string" ? body.windowId : null;
  let placement: PanelPlacement | undefined;
  try {
    placement = await canonicalPlacement(parsePanelPlacement(body.placement));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Invalid placement", 400);
  }
  if (body.focus !== undefined && typeof body.focus !== "boolean") {
    return error("focus must be a boolean", 400);
  }
  if (body.queue !== undefined && typeof body.queue !== "boolean") {
    return error("queue must be a boolean", 400);
  }
  const queue = body.queue === true;
  // Opening without focus leaves the window's worktree and active tab alone.
  const unfocused = body.focus === false ? { focus: false } : {};
  const placed = { ...(placement ? { placement } : {}), ...unfocused };
  const pinned = await namedWorktree(ctx, body.pinWtPath);
  if (body.pinWtPath !== undefined && !pinned) {
    return error("No project found for worktree", 404);
  }

  // Terminal mode: a new terminal panel in the window in use, its shell started in `cwd` by the
  // server right away, with an optional command typed into it. The command goes to that one spawn
  // only, so it is never persisted with the layout and cannot run twice.
  if (body.terminal !== undefined) {
    const terminal = body.terminal;
    if (typeof terminal !== "object" || terminal === null || Array.isArray(terminal)) {
      return error("terminal must be an object", 400);
    }
    const { cwd: rawCwd, command, title } = terminal as Record<string, unknown>;
    if (typeof rawCwd !== "string") return error("Missing terminal.cwd in body", 400);
    if (command !== undefined && typeof command !== "string") {
      return error("terminal.command must be a string", 400);
    }
    if (title !== undefined && typeof title !== "string") {
      return error("terminal.title must be a string", 400);
    }
    const cwd = await canonicalPath(rawCwd);
    const cwdStats = cwd ? await stat(cwd).catch(() => null) : null;
    if (!cwd || !cwdStats) return error("Directory not found", 404);
    if (!cwdStats.isDirectory()) return error("Not a directory", 400);

    let origin: AgentOrigin | undefined;
    if (body.agent !== undefined) {
      const parsed = AgentOriginSchema.safeParse(body.agent);
      if (!parsed.success) return error("agent must be an object of strings", 400);
      origin = parsed.data;
    }
    // A coding agent's terminal follows "When an Agent Starts a Terminal"; a person's always runs.
    // Never is answered before waiting for a window, which would only delay the refusal.
    const policy = origin ? ctx.agentTerminalPolicy() : "run";
    if (policy === "never") return error(AGENT_TERMINALS_BLOCKED, 403);

    // The panel belongs to the worktree named, else to the one holding `cwd`, else to the one the
    // window shows, else to Home (null), which a window shows with no worktree. With no window, the
    // terminal waits in the inbox for the next one, in Home unless a worktree holds it.
    const owner = pinned ?? (await owningWorktree(ctx, cwd));
    const window = ctx.activeWindow(windowId);
    if (!window && !queue) return error(NO_WINDOW, 503);
    const worktreePath = owner ?? window?.worktreePath ?? null;
    const request: TerminalLaunch = {
      cwd,
      worktreePath,
      ...(typeof command === "string" && command ? { command } : {}),
      ...(typeof title === "string" && title ? { title } : {}),
      ...placed,
      ...(origin ? { origin } : {}),
    };

    if (policy === "ask" && origin && !ctx.agentTerminals.runsAlways(worktreePath)) {
      return askForTerminal(ctx, request, origin, window);
    }
    return launchTerminal(ctx, request, window, windowId);
  }

  // URL mode: open in browser panel
  if (typeof body.url === "string") {
    if (!isHttpUrl(body.url)) {
      return error("Invalid URL — only http and https URLs are supported", 400);
    }
    if (body.incognito !== undefined && body.incognito !== true) {
      return error("incognito must be true", 400);
    }

    // An incognito tab opens in the window in use only, never in the other windows showing the
    // worktree, and never waits in the inbox, which is saved on disk: its URL stays in memory.
    if (body.incognito === true) {
      const wtPath = body.wtPath === undefined ? null : await namedWorktree(ctx, body.wtPath);
      if (body.wtPath !== undefined && !wtPath) return error("No project found for worktree", 404);
      const message: IncognitoUrlMessage = {
        type: "open_url",
        wtPath,
        data: { url: body.url, incognito: true, ...placed },
      };
      if (ctx.sendToActiveWindow(windowId, message)) return json({ ok: true });
      // 409, not 503: waiting for a window ends in the inbox, which an incognito tab never enters.
      return queue ? error(`${NO_WINDOW} to open an incognito tab in`, 409) : error(NO_WINDOW, 503);
    }

    // A link opened with Loxel as the browser names no worktree: the window in use opens it in the
    // worktree it shows, or in Home.
    if (body.wtPath === undefined) {
      const message: InboxMessage = {
        type: "open_url",
        wtPath: null,
        data: { url: body.url, ...placed },
      };
      if (ctx.sendToActiveWindow(windowId, message)) return json({ ok: true });
      return openWithoutWindow(ctx, queue, message, undefined);
    }

    const wtPath = await namedWorktree(ctx, body.wtPath);
    if (!wtPath) return error("No project found for worktree", 404);

    // Every window showing the worktree gets the page, but only the one in use applies the
    // placement and takes focus: a `--replace` must not close tabs, nor a page take over, in
    // windows the user did not target.
    const primary: InboxMessage = { type: "open_url", wtPath, data: { url: body.url, ...placed } };
    const shown = ctx.sendToWorktreeWindows(
      wtPath,
      windowId,
      { type: "open_url", wtPath, data: { url: body.url, focus: false } },
      primary,
    );
    // No window shows the worktree: the window in use opens it there, like a file, and with no
    // window connected it waits like a file.
    const target = windowForOpen(ctx, wtPath, body.focus, windowId);
    if (shown || ctx.sendToActiveWindow(target, primary)) return json({ ok: true });
    return openWithoutWindow(ctx, queue, primary, wtPath);
  }

  const filePath = body.filePath;
  if (typeof filePath !== "string") return error("Missing filePath or url in body", 400);
  const absolutePath = resolve(filePath);
  const stats = await stat(absolutePath).catch(() => null);
  if (!stats) return error("File not found", 404);
  // Pipes and devices would hang or flood the editor's read
  if (!stats.isFile() && !stats.isDirectory()) return error("Not a file or folder", 400);
  // Files and folders go to the window in use — from a loxel terminal, that terminal's window;
  // otherwise the focused one — which opens them in their worktree or its Others section.
  const path = (await canonicalPath(absolutePath)) ?? absolutePath;
  if (!stats.isDirectory()) {
    // The worktree of the command's URLs, if it is a project's: the file can open without it.
    const worktreePath = pinned ?? (await namedWorktree(ctx, body.commandWtPath));
    const message: InboxMessage = {
      type: "open_file",
      data: { filePath: path, ...(worktreePath ? { worktreePath } : {}), ...placed },
    };
    const unfocused = body.focus === false;
    // Null for a file outside every worktree, which opens in what the window shows.
    const owner = worktreePath ?? (queue || unfocused ? await owningWorktree(ctx, path) : null);
    const target = windowForOpen(ctx, owner, body.focus, windowId);
    if (ctx.sendToActiveWindow(target, message)) return json({ ok: true });
    const place = owner ?? undefined;
    return openWithoutWindow(ctx, queue, message, place);
  }

  // A folder is revealed in the file tree, which takes focus, and is never placed as a panel.
  if (body.focus === false) {
    return json({ ok: true, warning: "A folder is only revealed with focus; pass --focus" });
  }
  const ignored = placement ? "Layout flags do not" : pinned ? "--worktree does not" : null;
  const reply = ignored
    ? { warning: `${ignored} apply to a folder; it opens in the file tree` }
    : {};
  // Not kept for a window to come: a reveal is for the window in use, and the inbox's opens wait
  // unfocused. A caller that would queue knows no window is coming: a final answer (409), not one
  // to retry while a window comes (503).
  if (ctx.sendToActiveWindow(windowId, { type: "open_folder", data: { path } })) {
    return json({ ok: true, ...reply });
  }
  return queue ? error(NO_WINDOW_FOR_FOLDER, 409) : error(NO_WINDOW, 503);
}

// GET /api/tabs?worktree=&windowId= — `loxel tabs`: the tabs a window has in the worktree holding a
// path, and how they are arranged. The window answers for its layout; the server adds the status.
async function handleListTabs(req: Request, ctx: RouteContext): Promise<Response> {
  const { searchParams } = new URL(req.url);
  const path = searchParams.get("worktree");
  if (!path) return error("Missing worktree parameter", 400);
  const worktree = await namedWorktree(ctx, path);
  if (!worktree) return error("No project found for worktree", 404);
  let asked;
  try {
    asked = await ctx.askWindowTabs(worktree, searchParams.get("windowId"));
  } catch (err) {
    return error(err instanceof Error ? err.message : String(err), 504);
  }
  if (!asked) return error(NO_WINDOW, 503);

  const { terminals } = await ctx.listTerminals({ programs: false });
  const running = new Set(terminals.map((terminal) => terminal.id));
  const notified = new Set(
    ctx.notifications().flatMap(({ source }) => (isPanelSource(source) ? [source.panelId] : [])),
  );
  const worktreeId = await worktreeIdOf(worktree);
  const linkTo = (tabId: string | null) =>
    worktreeId === undefined ? {} : { link: formatLoxelLink({ worktreeId, tabId }) };
  const { tabs, ...layout } = asked.answer;
  const reply: WorktreeTabs = {
    worktree,
    ...linkTo(null),
    windowId: asked.windowId,
    ...layout,
    tabs: tabs.map(({ terminalId, ...listed }) => {
      const tab = { ...listed, ...linkTo(listed.id) };
      if (terminalId === undefined) {
        return tab.type === "browser" ? { ...tab, unread: notified.has(tab.id) } : tab;
      }
      return { ...tab, running: running.has(terminalId), unread: notified.has(terminalId) };
    }),
  };
  return json(reply);
}

// POST /api/tabs — `loxel tabs move|focus|close` and `loxel group`: have a window change the tabs it
// has in the worktree holding a path. What the window refused is in a 200's `failures`.
async function handleTabsCommand(req: Request, ctx: RouteContext): Promise<Response> {
  const body = TabsCommandBodySchema.safeParse(await req.json().catch(() => null));
  if (!body.success) return error(`Invalid tabs command: ${body.error.issues[0]?.message}`, 400);
  const { worktree: path, windowId = null, command } = body.data;
  const worktree = await namedWorktree(ctx, path);
  if (!worktree) return error("No project found for worktree", 404);
  try {
    const result = await ctx.runTabsCommand(worktree, windowId, command);
    return result ? json(result) : error(NO_WINDOW, 503);
  } catch (err) {
    return error(err instanceof Error ? err.message : String(err), 504);
  }
}

// POST /api/browser-control — `loxel --browser-use`: hand one window a page to open (`url`) or an open
// tab to find (`tab`) and ask the user about. Never kept in the open inbox: it needs an answer now.
async function handleBrowserControlRequest(req: Request, ctx: RouteContext): Promise<Response> {
  const parsed = browserControlRequestBodySchema.safeParse(await parseBody(req));
  if (!parsed.success) {
    return error(parsed.error.issues[0]?.message ?? "Invalid browser control request", 400);
  }
  const body = parsed.data;
  const { url, tab, wtPath: rawWtPath, windowId, focus, incognito, terminalId } = body;
  let placement: PanelPlacement | undefined;
  try {
    placement = await canonicalPlacement(parsePanelPlacement(body.placement));
  } catch (err) {
    return error(err instanceof Error ? err.message : "Invalid placement", 400);
  }
  const wtPath = rawWtPath === undefined ? null : await namedWorktree(ctx, rawWtPath);
  if (rawWtPath !== undefined && !wtPath) return error("No project found for worktree", 404);

  const requestId = ctx.browserControl.create(terminalId ? { terminalId } : {});
  if (!requestId) return error("Too many browser control requests are waiting in Loxel", 429);
  const data: BrowserControlRequestData = {
    requestId,
    wtPath,
    ...(url === undefined ? {} : { url }),
    ...(tab === undefined ? {} : { tab }),
    ...(incognito === true ? { incognito } : {}),
    ...(terminalId ? { terminalId } : {}),
    ...(placement ? { placement } : {}),
    ...(focus === false ? { focus } : {}),
  };
  const message: WsMessage = { type: "browser_control_request", data };
  const inUse = windowId ?? null;
  // One window asks: the one in use among those showing the worktree, else the one in use. An
  // incognito tab opens in the window in use only, as `POST /api/open` opens one.
  const sent =
    (wtPath !== null &&
      incognito !== true &&
      ctx.sendToWorktreeWindows(wtPath, inUse, null, message)) ||
    ctx.sendToActiveWindow(inUse, message);
  if (sent) return json({ requestId }, 202);
  ctx.browserControl.discard(requestId);
  return error(NO_WINDOW, 503);
}

// GET /api/browser-control/:id — whether the user answered a `loxel --browser-use` request yet
function handleBrowserControlStatus(ctx: RouteContext, requestId: string): Response {
  const status = ctx.browserControl.status(requestId);
  if (!status) return error("No such browser control request; Loxel may have restarted", 404);
  return json(status);
}

// POST /api/browser-control/answer — how a request ended, from the window that asked
async function handleBrowserControlAnswer(req: Request, ctx: RouteContext): Promise<Response> {
  const parsed = browserControlAnswerSchema.safeParse(await parseBody(req));
  if (!parsed.success) return error("Invalid browser control answer", 400);
  const { requestId, result } = parsed.data;
  if (!ctx.browserControl.answer(requestId, result)) {
    return error("This request was already answered, or has expired", 404);
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------------------
// Full-text search via ripgrep
// ---------------------------------------------------------------------------

/** Convert a byte offset to a character offset in a UTF-8 string. */
function byteOffsetToCharOffset(text: string, byteOffset: number): number {
  const buf = Buffer.from(text, "utf-8");
  return Buffer.from(buf.buffer, buf.byteOffset, Math.min(byteOffset, buf.length)).toString("utf-8")
    .length;
}

type RgSubmatch = { match: { text: string }; start: number; end: number };
type RgMatchData = {
  path: { text: string };
  lines: { text: string };
  line_number: number;
  submatches: RgSubmatch[];
};
type RgMatchLine = { type: "match"; data: RgMatchData };

function isRgMatchLine(raw: unknown): raw is RgMatchLine {
  if (!raw || typeof raw !== "object") return false;
  const r = raw as Record<string, unknown>;
  if (r.type !== "match") return false;
  const d = r.data as Record<string, unknown> | undefined;
  return !!(
    d?.path &&
    d?.lines &&
    typeof d?.line_number === "number" &&
    Array.isArray(d?.submatches)
  );
}

/** Parse rg --json stdout line-by-line, killing the process once maxResults is reached. */
async function collectSearchMatches(
  proc: ReturnType<typeof Bun.spawn>,
  maxResults: number,
  signal: AbortSignal,
): Promise<{ matches: SearchMatch[]; truncated: boolean }> {
  const matches: SearchMatch[] = [];
  let truncated = false;
  let partial = "";

  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();

  const onAbort = () => proc.kill();
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;

      partial += decoder.decode(value, { stream: true });
      const lines = partial.split("\n");
      partial = lines.pop()!; // keep incomplete last line

      for (const line of lines) {
        if (!line) continue;
        let raw: unknown;
        try {
          raw = JSON.parse(line);
        } catch (e) {
          searchLog.warn("rg JSON parse error", { line, error: e });
          continue;
        }
        if (!isRgMatchLine(raw)) continue;
        const data = raw.data;
        const filePath = data.path.text;
        const lineText = data.lines.text.replace(/\n$/, "");
        const lineNumber = data.line_number;

        for (const sub of data.submatches) {
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
          const matchStart = byteOffsetToCharOffset(lineText, sub.start);
          const matchEnd = byteOffsetToCharOffset(lineText, sub.end);
          matches.push({
            filePath,
            line: lineNumber,
            column: matchStart + 1,
            lineText,
            matchStart,
            matchEnd,
          });
        }

        if (truncated) {
          proc.kill();
          return { matches, truncated };
        }
      }
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
    reader.releaseLock();
  }

  return { matches, truncated };
}

// GET /api/search
async function handleSearch(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveWorktreeFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;

  const url = new URL(req.url);
  const q = url.searchParams.get("q") ?? "";
  if (!q) return json({ matches: [], truncated: false });

  const useRegex = url.searchParams.get("regex") === "true";
  const caseSensitive = url.searchParams.get("caseSensitive") === "true";
  const wholeWord = url.searchParams.get("wholeWord") === "true";
  const maxResults = Math.min(parseInt(url.searchParams.get("maxResults") ?? "500", 10), 2000);
  const scope = url.searchParams.get("scope") ?? "all";
  const pathsParam = url.searchParams.get("paths") ?? "";
  const globsParam = url.searchParams.get("globs") ?? "";

  const args: string[] = [
    "rg",
    "--json",
    "--line-number",
    "--column",
    "--max-columns",
    "500",
    "--max-count",
    "50",
  ];

  if (scope === "ignored") args.push("--no-ignore");

  // Extension glob filters (e.g. --glob '*.ts' --glob '*.tsx')
  if (globsParam) {
    for (const g of globsParam.split(",")) {
      const trimmed = g.trim();
      if (trimmed) args.push("--glob", trimmed);
    }
  }

  if (!useRegex) args.push("--fixed-strings");
  if (wholeWord) args.push("--word-regexp");
  args.push(caseSensitive ? "--case-sensitive" : "--ignore-case");
  args.push("--", q);

  // Determine search paths based on scope and paths params
  const resources = ctx.getWorktreeResources(resolved.wtPath);
  const detachedDir = resources?.detachedFilesService.dir;

  if (pathsParam) {
    // Explicit paths — resolve each relative to worktree root and validate
    for (const rel of pathsParam.split(",")) {
      const trimmed = rel.trim();
      if (!trimmed) continue;
      const abs = resolve(resolved.wtPath, trimmed);
      if (!abs.startsWith(resolved.wtPath + "/") && abs !== resolved.wtPath) {
        return error(`Path escapes worktree: ${trimmed}`, 400);
      }
      if (existsSync(abs)) args.push(abs);
    }
    // For scope=all with explicit paths, also include drafts
    if (scope === "all" && detachedDir && existsSync(detachedDir)) {
      args.push(detachedDir);
    }
  } else if (scope === "drafts") {
    if (detachedDir && existsSync(detachedDir)) {
      args.push(detachedDir);
    } else {
      return json({ matches: [], truncated: false });
    }
  } else {
    // all, worktree, or ignored — search the worktree directory
    args.push(resolved.wtPath);
    if (scope === "all" && detachedDir && existsSync(detachedDir)) {
      args.push(detachedDir);
    }
  }

  try {
    const proc = trackTool(
      { name: "rg", dir: resolved.wtPath },
      measureSpawn("rg", () =>
        Bun.spawn(args, { stdout: "pipe", stderr: "pipe", env: buildSpawnEnv() }),
      ),
    );
    const result = await collectSearchMatches(proc, maxResults, req.signal);
    const exitCode = await proc.exited;

    // rg exits 1 for "no matches" and 2 for errors (e.g. invalid regex)
    if (exitCode === 2) {
      const stderr = await new Response(proc.stderr).text();
      return error(stderr.trim() || "Search failed (invalid pattern?)", 400);
    }

    return json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Search failed";
    if (message.includes("ENOENT") || message.includes("not found")) {
      return error("ripgrep (rg) is not installed", 500);
    }
    return error(message, 500);
  }
}

// GET /api/search-scopes
async function handleSearchScopes(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveWorktreeFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;

  const [packages, fileIndex] = await Promise.all([
    findWorkspacePackages(resolved.wtPath),
    collectWorktreeFileIndex(resolved.wtPath),
  ]);

  return json({
    packages: packages.map((p) => ({ name: p.name, relativePath: p.relativeDir })),
    dirs: fileIndex.dirs,
    extensions: fileIndex.extensions,
  });
}

const BINARY_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "ico",
  "webp",
  "avif",
  "svg",
  "woff",
  "woff2",
  "ttf",
  "otf",
  "eot",
  "mp3",
  "mp4",
  "wav",
  "ogg",
  "webm",
  "flac",
  "aac",
  "zip",
  "gz",
  "tar",
  "bz2",
  "7z",
  "rar",
  "zst",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "exe",
  "dll",
  "so",
  "dylib",
  "o",
  "a",
  "lib",
  "wasm",
  "node",
  "pyc",
  "class",
  "sqlite",
  "db",
  "sqlite3",
  "pbxproj",
  "xcworkspacedata",
]);

/** Use ripgrep --files to collect all non-ignored dirs and file extensions in the worktree. */
async function collectWorktreeFileIndex(
  wtPath: string,
): Promise<{ dirs: string[]; extensions: string[] }> {
  const proc = trackTool(
    { name: "rg", dir: wtPath },
    measureSpawn("rg", () =>
      Bun.spawn(["rg", "--files", "--hidden", "--glob", "!.git/", "--sort", "path", wtPath], {
        stdout: "pipe",
        stderr: "pipe",
        env: buildSpawnEnv(),
      }),
    ),
  );
  const text = await new Response(proc.stdout).text();
  await proc.exited;

  const dirs = new Set<string>();
  const extCounts = new Map<string, number>();
  const prefix = wtPath + "/";

  for (const line of text.split("\n")) {
    if (!line.startsWith(prefix)) continue;
    const rel = line.slice(prefix.length);

    // Collect parent directories
    let idx = rel.indexOf("/");
    while (idx !== -1) {
      dirs.add(rel.slice(0, idx));
      idx = rel.indexOf("/", idx + 1);
    }

    // Collect extension
    const dotIdx = rel.lastIndexOf(".");
    if (dotIdx !== -1 && dotIdx < rel.length - 1) {
      const ext = rel.slice(dotIdx + 1);
      extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);
    }
  }

  const sortedDirs = [...dirs].sort();
  // Sort extensions by frequency (most common first), exclude binary formats
  const sortedExts = [...extCounts.entries()]
    .filter(([ext]) => !BINARY_EXTENSIONS.has(ext))
    .sort((a, b) => b[1] - a[1])
    .map(([ext]) => ext);

  return { dirs: sortedDirs, extensions: sortedExts };
}

const FILE_INDEX_MAX_FILES = 100_000;

/** Use ripgrep --files to collect all relative file paths in the worktree for quick-open search. */
async function collectFileList(wtPath: string): Promise<{ files: string[]; truncated: boolean }> {
  const proc = trackTool(
    { name: "rg", dir: wtPath },
    measureSpawn("rg", () =>
      Bun.spawn(["rg", "--files", "--hidden", "--glob", "!.git/", "--sort", "path", wtPath], {
        stdout: "pipe",
        stderr: "pipe",
        env: buildSpawnEnv(),
      }),
    ),
  );
  const text = await new Response(proc.stdout).text();
  await proc.exited;

  const files: string[] = [];
  let truncated = false;
  const prefix = wtPath + "/";

  for (const line of text.split("\n")) {
    if (!line.startsWith(prefix)) continue;
    if (files.length < FILE_INDEX_MAX_FILES) {
      files.push(line.slice(prefix.length));
    } else {
      truncated = true;
    }
  }

  return { files, truncated };
}

// GET /api/file-index — list all file paths in the worktree for quick-open search
async function handleFileIndex(req: Request, ctx: RouteContext): Promise<Response> {
  const resolved = resolveWorktreeFromReq(req, ctx);
  if (resolved instanceof Response) return resolved;

  return json(await collectFileList(resolved.wtPath));
}

/** Created on the first "Open In" request; owns the LaunchServices helper process. */
let launchServices: LaunchServicesClient | undefined;

// ---------------------------------------------------------------------------
// Unified route table
// ---------------------------------------------------------------------------

const routes: Record<string, Record<string, RouteHandler>> = {
  GET: {
    "/api/projects": handleGetProjects,
    "/api/browse": handleBrowse,
    "/api/projects/scan-suggestions": handleScanSuggestions,
    "/api/log": handleLog,
    "/api/graph": handleGraph,
    "/api/branch-commits": handleBranchCommits,
    "/api/status": handleStatus,
    "/api/diff": handleDiff,
    "/api/branches": handleBranches,
    "/api/branches/recent": handleRecentBranches,
    "/api/refs": handleRefs,
    "/api/file-lines": handleFileLines,
    "/api/file-content": handleFileContent,
    "/api/file-raw": handleFileRaw,
    "/api/media-frame": handleMediaFrame,
    "/api/worktree-statuses": handleWorktreeStatuses,
    "/api/diagnostics": handleDiagnostics,
    "/api/files": handleFiles,
    "/api/logs": handleLogs,
    "/api/detached-files": handleDetachedFiles,
    "/api/detached-file-content": handleDetachedFileContent,
    "/api/external-files": handleExternalFiles,
    "/api/path-info": handlePathInfo,
    "/api/worktree/find": handleFindWorktree,
    "/api/terminals": handleListTerminals,
    "/api/resource-usage": handleResourceUsage,
    "/api/resource-history": handleResourceHistory,
    "/api/resource-history/usage": handleResourceHistoryUsage,
    "/api/tabs": handleListTabs,
    "/api/search": handleSearch,
    "/api/search-scopes": handleSearchScopes,
    "/api/file-index": handleFileIndex,
    "/api/schemas/resolve": handleSchemaResolve,
    "/api/version": handleGetVersion,
    "/api/session": handleGetSession,
    "/api/detected-formatters": handleDetectedFormatters,
    ...toolchainGetRoutes,
    "/api/repo-trust": handleGetRepoTrust,
    "/api/repo-trust/list": handleListRepoTrust,
    "/api/editorconfig": handleEditorConfig,
  },
  POST: {
    "/api/log": handleLogIngest,
    "/api/projects": handleAddProject,
    "/api/projects/detect": handleDetectPath,
    "/api/projects/create": handleCreateProject,
    "/api/projects/clone": handleCloneProject,
    "/api/projects/init": handleInitProject,
    "/api/projects/convert": handleConvertProject,
    "/api/stage": handleStage,
    "/api/unstage": handleUnstage,
    "/api/commit": handleCommit,
    "/api/checkout": handleCheckout,
    "/api/reset": handleReset,
    "/api/cherry-pick": handleCherryPick,
    "/api/revert": handleRevert,
    "/api/branch/create": handleBranchCreate,
    "/api/branch/delete": handleBranchDelete,
    "/api/branch/rename": handleBranchRename,
    "/api/discard": handleDiscard,
    "/api/revert-to-head": handleRevertToHead,
    "/api/stage-hunk": handleStageHunk,
    "/api/unstage-hunk": handleUnstageHunk,
    "/api/file-write": handleFileWrite,
    "/api/worktree/plan-add": handlePlanAddWorktree,
    "/api/worktree/plan-base": handlePlanWorktreeBase,
    "/api/worktree/create": handleCreateWorktree,
    "/api/worktree/run-init-hook": handleRunInitHook,
    "/api/worktree/plan-remove": handlePlanRemoveWorktree,
    "/api/worktree/remove": handleRemoveWorktree,
    "/api/worktree/meta": handleUpdateWorktreeMeta,
    "/api/worktree/plan-enable-metadata": handlePlanEnableWorktreeMetadata,
    "/api/worktree/enable-metadata": handleEnableWorktreeMetadata,
    "/api/files/unwatch": handleFilesUnwatch,
    "/api/files/rename": handleFileRename,
    "/api/files/delete": handleFileDelete,
    "/api/files/move": handleFileMove,
    "/api/files/undo": handleFileUndo,
    "/api/files/redo": handleFileRedo,
    "/api/files/create-file": handleFileCreateFile,
    "/api/files/create-dir": handleFileCreateDir,
    "/api/files/copy": handleFileCopy,
    "/api/detached-file-create": handleDetachedFileCreate,
    "/api/detached-file-move": handleDetachedFileMove,
    "/api/detached-file-delete": handleDetachedFileDelete,
    "/api/detached-file-rename": handleDetachedFileRename,
    "/api/detached-file-copy-to-project": handleDetachedFileCopyToProject,
    "/api/schemas/sync": handleSchemaSync,
    "/api/schemas/ensure": handleSchemaEnsure,
    "/api/schemas/consent": handleSchemaConsent,
    "/api/schemas/never-fetch": handleSchemaNeverFetch,
    "/api/open": handleOpen,
    "/api/tabs": handleTabsCommand,
    "/api/terminals/frozen": handleSetTerminalFrozen,
    "/api/resource-usage/tabs": handleListWindowTabs,
    "/api/resource-usage/end": handleEndProcesses,
    "/api/resource-usage/restart-language-server": handleRestartLanguageServer,
    "/api/browser-control": handleBrowserControlRequest,
    "/api/browser-control/answer": handleBrowserControlAnswer,
    "/api/agent-terminals/answer": handleAgentTerminalAnswer,
    "/api/agent-terminals/clear-always": handleClearAgentTerminalWorktrees,
    "/api/external-folders/add": handleExternalFolderAdd,
    "/api/external-folders/remove": handleExternalFolderRemove,
    ...toolchainPostRoutes,
    "/api/repo-trust": handleSetRepoTrust,
  },
};

// ---------------------------------------------------------------------------
// Request dispatcher
// ---------------------------------------------------------------------------

export async function handleRequest(req: Request, ctx: RouteContext): Promise<Response> {
  const url = new URL(req.url);
  const method = req.method;
  const pathname = url.pathname;
  stress.track("api-request", `${method} ${pathname}`);

  // Static route table — checked first so dynamic patterns don't shadow named routes
  const handler = routes[method]?.[pathname];
  if (handler) {
    try {
      return await handler(req, ctx);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // Dynamic route: /api/browser-control/:id (a `loxel --browser-use` request's answer, if any)
  const browserControlMatch = pathname.match(/^\/api\/browser-control\/([^/]+)$/);
  if (browserControlMatch?.[1] && method === "GET") {
    return handleBrowserControlStatus(ctx, browserControlMatch[1]);
  }

  // Dynamic route: /api/projects/:id/delete (delete project from disk)
  const projectDeleteMatch = pathname.match(/^\/api\/projects\/([^/]+)\/delete$/);
  if (projectDeleteMatch?.[1] && req.method === "POST") {
    try {
      return await handleDeleteProjectFromDisk(req, ctx, projectDeleteMatch[1]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // Dynamic route: /api/projects/:id/worktrees (list worktrees without switching)
  const projectWtMatch = pathname.match(/^\/api\/projects\/([^/]+)\/worktrees$/);
  if (projectWtMatch?.[1] && req.method === "GET") {
    try {
      const data = await projectStore.loadProjects();
      const project = data.projects.find((p) => p.id === projectWtMatch[1]);
      if (!project) return error("Project not found", 404);
      return await handleProjectWorktrees(project.path);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // Dynamic route: /api/projects/:id
  const projectIdMatch = pathname.match(/^\/api\/projects\/([^/]+)$/);
  if (projectIdMatch?.[1]) {
    try {
      return await handleProjectByIdRequest(req, ctx, projectIdMatch[1]);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // Promote closed windows' session-scoped layouts to canonical, in order (called on window close)
  if (pathname === "/api/layout/promote" && method === "POST") {
    try {
      const body = await parseBody(req);
      // Window IDs only: a malformed one could carry LIKE-pattern wildcards (% / _) matching
      // unrelated session rows.
      const parsed = PromoteLayoutBodySchema.safeParse(body);
      if (!parsed.success) return error("Invalid 'windowIds': expected an array of UUIDs", 400);
      storeDb.promoteLayoutSessions(parsed.data.windowIds);
      return json({ success: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // Dynamic route: /api/stores/:key
  const storeKeyMatch = pathname.match(/^\/api\/stores\/([^/]+)$/);
  if (storeKeyMatch?.[1]) {
    const storeKey = decodeURIComponent(storeKeyMatch[1]);
    const isSettings = storeKey === SETTINGS_STORE_KEY;
    try {
      if (method === "GET") {
        const value = storeDb.getStore(storeKey);
        if (!isSettings || !value) return json({ value });
        const stripped = stripLegacyAgentSettings(value);
        if (stripped !== value) storeDb.putStore(storeKey, stripped);
        return json({ value: stripped });
      }
      if (method === "PUT") {
        if (isRepoTrustStoreKey(storeKey)) return error("Not writable through this route", 403);
        const body = await parseBody(req);
        if (typeof body.value !== "string") return error("Missing 'value' string in body", 400);
        if (isLayoutRowOfMissingWorktree(storeKey)) return json({ success: true });
        const stored = isSettings ? stripLegacyAgentSettings(body.value) : body.value;
        storeDb.putStore(storeKey, stored);
        // Broadcast to all clients for cross-tab sync
        try {
          const parsed = JSON.parse(stored);
          if (parsed?.state && typeof parsed.state === "object") {
            const nonce = typeof body.nonce === "string" ? body.nonce : undefined;
            ctx.broadcastAll({
              type: "store_updated",
              key: storeKey,
              state: parsed.state,
              ...(nonce && { nonce }),
            });
          }
        } catch {
          // Skip broadcast on parse failure
        }
        return json({ success: true });
      }
      return error("Method not allowed", 405);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // LocalDb routes — scoped to project
  if (pathname.startsWith("/api/localdb")) {
    const resolved = resolveProjectFromReq(req, ctx);
    if (resolved instanceof Response) return resolved;
    try {
      const localDbResponse = await handleLocalDbRequest(req, {
        localDb: resolved.project.localDb,
        onChange: (change) =>
          ctx.broadcastToProject(resolved.project.cwd, {
            type: "localdb_changed",
            projectPath: resolved.project.cwd,
            data: change,
          }),
      });
      if (localDbResponse) return localDbResponse;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // Review/comment routes use path-pattern matching — need project from params
  if (
    pathname.startsWith("/api/reviews") ||
    pathname.startsWith("/api/placed-threads") ||
    pathname.startsWith("/api/comments/threads")
  ) {
    const resolved = resolveProjectFromReq(req, ctx);
    if (resolved instanceof Response) return resolved;
    try {
      const reviewResponse = await handleReviewRequest(req, {
        reviewDb: resolved.project.reviewDb,
        cwd: resolved.cwd,
        authorName: resolved.project.authorName,
      });
      if (reviewResponse) return reviewResponse;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      return error(message, 500);
    }
  }

  // "Open In" routes (macOS only) — Finder reveal and open-with-app
  if (pathname.startsWith("/api/open-in/")) {
    if (process.platform !== "darwin") return error("Open In is only supported on macOS", 501);
    launchServices ??= new LaunchServicesClient();
    try {
      const openInResponse = await handleOpenInRequest(req, {
        // Files of open worktrees, drafts and external files, or anything inside a known
        // project's repo or worktrees directory (e.g. worktrees listed in the sidebar)
        isManagedPath: (path) =>
          ctx.resolveFilePath(path) !== null || ctx.findProjectForPath(path) !== undefined,
        launchServices,
        folderApps: () => listFolderApps(),
        runOpen: runOpenCommand,
      });
      if (openInResponse) return openInResponse;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      openInLog.warn(`Open In request failed: ${req.method} ${pathname}`, { err });
      return error(message, 500);
    }
  }

  return error("Not found", 404);
}
