import type { OpenTerminalRequest } from "@/open-request";
import type { TerminalColors } from "@/terminal-screen/palette";

import type { AgentOrigin, AgentTerminalsState } from "./agent-terminal-model";
import type { RefInfo, StatusInfo, WorktreeStatusInfo } from "./git-models";
import type { LogEntry } from "./log-entry-model";
import type { BrowserNotificationSource, ServerNotification } from "./notification-model";
import type { PanelOpenOptions } from "./panel-placement-model";
import type { DirEntry } from "./project-files-model";
import type { SchemaConsentState } from "./schema-consent-model";
import type { TabsCommand, TabsCommandResult } from "./tabs-command-model";
import type { WindowTabs } from "./tabs-model";
import type { TerminalState } from "./terminal-stream";
import type { ToolchainChangedMessage } from "./toolchain-status-model";
import type { ListedTab } from "./window-tabs-model";

/**
 * Who moved a file: Loxel (a file operation in any window) or another process. Only moves from
 * another process are announced to the user; Loxel's own are already visible where they happened.
 */
export type FileMoveSource = "loxel" | "external";

/**
 * How a terminal's session ended: its program exited, or the terminal host running it stopped
 * unexpectedly, taking the program with it. A program that exited while no server was connected
 * may have lost its exit code (null; an older terminal host keeps none), or the output its panel
 * had not shown yet (`outputLost`), when the host had to let it go to stay within its limits.
 */
export type TerminalEnd =
  | { reason: "exited"; exitCode: number | null; outputLost: boolean }
  | { reason: "host_lost" };

/**
 * What a terminal panel is told about its session while it runs: its attach (or the spawn before
 * it) failed, with why; or the terminal host running it stopped answering, so its output waits
 * until the host answers again.
 */
export type TerminalNotice =
  | { notice: "attach_failed"; message: string }
  | { notice: "host_unresponsive" };

/**
 * Which server a client is talking to. `serverId` is generated once per state directory and kept
 * across restarts; `bootEpoch` is new with every server process, so a changed epoch under the
 * same `serverId` means the server restarted.
 */
export interface ServerIdentity {
  serverId: string;
  bootEpoch: string;
}

/**
 * A page to open in an incognito tab (`loxel --incognito`). Never an inbox message: the inbox is
 * saved on disk, and an incognito tab's URL never is.
 */
export interface IncognitoUrlMessage {
  type: "open_url";
  wtPath: string | null;
  data: { url: string; incognito: true } & PanelOpenOptions;
}

/** What a window gets for `loxel --browser-use` (see `browser_control_request`). */
export interface BrowserControlRequestData extends PanelOpenOptions {
  requestId: string;
  /** The worktree to open `url` in, or null for what the window shows. */
  wtPath: string | null;
  url?: string;
  tab?: string;
  incognito?: true;
  /** The asking terminal's `LOXEL_TERMINAL_ID`, a hint for the prompt. */
  terminalId?: string;
}

/** What `POST /api/open` (`loxel <path>`, `loxel terminal`) sends a window. */
export type OpenRequestMessage =
  // Worktree-scoped, or for the window in use when no window shows the worktree. A null `wtPath`
  // (a link opened with Loxel as the browser) is for the window in use, in what it shows. An
  // incognito tab's is for the window in use only.
  | {
      type: "open_url";
      wtPath: string | null;
      data: { url: string; incognito?: never } & PanelOpenOptions;
    }
  | IncognitoUrlMessage
  // Window-scoped (sent to the window the user is working in)
  | { type: "open_file"; data: OpenFilePanel }
  | { type: "open_folder"; data: { path: string } }
  | { type: "open_terminal"; data: OpenTerminalPanel };

/** What the open inbox keeps for a window to come: any open request but a folder's. */
export type InboxOpenMessage = Exclude<
  OpenRequestMessage,
  { type: "open_folder" } | IncognitoUrlMessage
>;

/** Server-to-client WebSocket message types (JSON text frames) */
export type WsMessage =
  // First message on every connection; the client resyncs from it (see `WsClient`)
  | ({ type: "server_hello"; version: string } & ServerIdentity)
  // Worktree-scoped (sent to worktree subscribers only)
  | { type: "status_changed"; wtPath: string; data: StatusInfo }
  | { type: "files_dir_changed"; wtPath: string; data: { dir: string; entries: DirEntry[] } }
  | { type: "file_content_changed"; wtPath: string; data: { path: string; nonces: string[] } }
  /** A file an editor has open was renamed or moved (absolute paths). */
  | {
      type: "file_moved";
      wtPath: string;
      data: { oldPath: string; newPath: string; source: FileMoveSource };
    }
  | { type: "detached_files_changed"; wtPath: string; data: { entries: DirEntry[] } }
  | { type: "external_files_changed"; wtPath: string; data: { entries: DirEntry[] } }
  | { type: "worktree_files_resynced"; wtPath: string; projectPath: string }
  | ToolchainChangedMessage
  | OpenRequestMessage
  /**
   * An open request made while no window was connected. The window answers `inbox_open_done` once
   * it has added the tab. If it closes before that, another window gets the request.
   */
  | { type: "open_from_inbox"; inboxId: string; message: InboxOpenMessage }
  // Project-scoped (sent to all subscribers under project)
  | { type: "refs_changed"; projectPath: string; data: RefInfo[] }
  | { type: "log_changed"; projectPath: string }
  | { type: "worktree_status_changed"; projectPath: string; data: WorktreeStatusInfo[] }
  | { type: "worktrees_changed"; data: { projectPath: string } }
  | {
      type: "localdb_changed";
      projectPath: string;
      data: { tableName?: string; tableId?: number; scope: "schema" | "data" | "views" };
    }
  // Global (sent to all clients)
  /** `wtPath`: the worktree whose subscription the server refused. */
  | { type: "error"; message: string; wtPath?: string }
  | ({ type: "terminal_exit"; id: string } & TerminalEnd)
  | ({ type: "terminal_notice"; id: string } & TerminalNotice)
  /** `insteadOfScreens`: the answer to an attach with `screens` that the session's host cannot do. */
  | ({ type: "terminal_state"; insteadOfScreens?: true } & TerminalState)
  /**
   * The terminal's PTY size, sent to every client attached to it but the active one (the one that
   * last claimed it, or attached with no other client attached), which render at that size; also
   * sent to a client whose attach joined other clients, which does not claim the terminal.
   */
  | { type: "terminal_size"; id: string; cols: number; rows: number }
  /** A terminal session started or ended: what `GET /api/terminals` lists changed. */
  | { type: "terminals_changed" }
  | { type: "log_entries"; data: LogEntry[] }
  | { type: "log_error_count"; delta: number }
  | { type: "log_error_snapshot"; total: number }
  // Notifications (global)
  | { type: "notification_added"; data: ServerNotification }
  | { type: "notification_dismissed"; id: string }
  | { type: "notification_panel_dismissed"; panelId: string }
  | { type: "notifications_cleared" }
  | { type: "notifications_sync"; data: readonly ServerNotification[] }
  | { type: "store_updated"; key: string; state: Record<string, unknown>; nonce?: string }
  | { type: "schema_consent_changed"; data: SchemaConsentState }
  /** Agents' terminals waiting for an answer, or the worktrees that always run them, changed. */
  | { type: "agent_terminals_changed"; data: AgentTerminalsState }
  /**
   * `loxel --browser-use`: open `url` in a new tab (as `open_url` does) or find the open tab `tab`
   * matches, have the user asked, and answer with `POST /api/browser-control/answer`. Sent to one
   * window.
   */
  | { type: "browser_control_request"; data: BrowserControlRequestData }
  /**
   * `loxel tabs`, sent to one window: it answers `tabs_answer` with the tabs it has in the worktree.
   */
  | { type: "tabs_request"; requestId: string; wtPath: string }
  /** The Resource Monitor of another window lists all tabs: answered with `all_tabs_answer`. */
  | { type: "all_tabs_request"; requestId: string; worktrees: string[] }
  /**
   * `loxel tabs move`, `loxel group merge` and the like, sent to one window: it changes the tabs it
   * has in the worktree and answers `tabs_command_answer`.
   */
  | { type: "tabs_command_request"; requestId: string; wtPath: string; command: TabsCommand }
  /** A terminal that asked for browser control ended: end the grants it holds. */
  | { type: "browser_control_terminal_ended"; terminalId: string }
  // Some repository's trust or restrictions changed (global, like the worktrees sharing it)
  | { type: "repo_trust_changed" };

/** Terminal notification sequences Loxel understands; see docs/TERMINALS.md#notifications. */
export const NOTIFICATION_SEQUENCES = ["osc9", "osc777", "osc99"] as const;
/** `osc9`: iTerm2 style; `osc777`: rxvt-unicode style; `osc99`: Kitty style. */
export type NotificationSequence = (typeof NOTIFICATION_SEQUENCES)[number];
export type NotificationSequences = Record<NotificationSequence, boolean>;
export const DEFAULT_NOTIFICATION_SEQUENCES: NotificationSequences = {
  osc9: true,
  osc777: true,
  osc99: true,
};

/**
 * A file the server asks a window to open (`loxel <file>`, Finder). It opens in `worktreePath` if
 * the command named one, else in the worktree holding it, else in the window's active worktree.
 */
export type OpenFilePanel = { filePath: string; worktreePath?: string } & PanelOpenOptions;

/**
 * A terminal panel the server asks a window to create (`loxel terminal`, the quickstart's command
 * field). The server has already minted `terminalId` and started its shell in `cwd`, with the
 * command typed in, so the renderer only places the panel in `worktreePath`, the worktree the
 * session belongs to, or in Home when it is null.
 */
export type OpenTerminalPanel = Omit<OpenTerminalRequest, "command"> & {
  terminalId: string;
  worktreePath: string | null;
  /** The coding agent that started it (`loxel terminal`), for its tab's tooltip. */
  origin?: AgentOrigin;
} & PanelOpenOptions;

/** A terminal session and where its shell starts, as the panel sends it when attaching. */
export interface TerminalSpawnTarget {
  id: string;
  /** Directory the shell starts in. */
  cwd: string;
  /** The panel's worktree, exposed to the shell as `LOXEL_WORKTREE`; absent for a Home terminal. */
  worktreePath?: string;
  scrollbackLines?: number;
  /** The panel's window, exposed to the shell as `LOXEL_WINDOW_ID`. */
  windowId?: string;
  /** Activate the worktree's Python environment in the shell (`terminal.activatePythonEnv`); defaults to true. */
  activatePythonEnv?: boolean;
}

/** Client-to-server WebSocket message types (JSON text frames) */
export type WsClientMessage =
  | { type: "subscribe_worktree"; worktreePath: string }
  | { type: "unsubscribe_worktree"; worktreePath: string }
  | { type: "subscribe_logs" }
  | { type: "unsubscribe_logs" }
  | ({
      /**
       * Bind a mounted xterm to a terminal session, spawning the shell if the session does not
       * exist. It claims the terminal only when no other client is attached to it. The
       * {@link TerminalSpawnTarget} fields apply only when spawning, except `scrollbackLines`,
       * which is applied on every attach like `cols` and `rows`.
       * `sinceEpoch`/`sinceOffset` identify the session and stream offset the client's xterm is
       * already current to (a reconnect with a live xterm); omit them for a fresh xterm.
       */
      type: "terminal_attach";
      cols: number;
      rows: number;
      sinceEpoch?: string;
      sinceOffset?: number;
      /**
       * Set by a client that wants the session's screens, which its worker subscribes to
       * (api/screen-protocol.ts), instead of its output: the colors it shows the terminal in. A
       * session whose terminal host streams no screens is answered with a `terminal_state` all the
       * same, and so does a server from before this field: the client then has to show it with an
       * xterm.
       */
      screens?: TerminalColors;
    } & TerminalSpawnTarget)
  /** A client that gets screens shows the terminal in other colors. */
  | { type: "terminal_colors"; id: string; colors: TerminalColors }
  /** Stop streaming output to this client; the session keeps running. Sent on unmount. */
  | { type: "terminal_detach"; id: string }
  /**
   * The client's size. The client becomes the terminal's active one: the PTY takes its size, and
   * only its input is written. Sent on a refit, and when the user types, clicks or focuses the
   * terminal, before the input that follows.
   */
  | { type: "terminal_resize"; id: string; cols: number; rows: number }
  | { type: "terminal_destroy"; id: string }
  /**
   * Flow control: the client has parsed `bytes` more bytes of output under the sync whose
   * `terminal_state` carried `syncOffset`; acks for an older sync are ignored.
   */
  | { type: "terminal_ack"; id: string; syncOffset: number; bytes: number }
  // External files
  | { type: "close_external_file"; worktreePath: string; filePath: string }
  | { type: "register_external_files"; worktreePath: string; filePaths: string[] }
  // Window identity and focus (target requests such as `loxel <folder>` at the window in use)
  | { type: "window_hello"; windowId: string }
  | { type: "window_focused" }
  /** The window added the tab of an `open_from_inbox` request. */
  | { type: "inbox_open_done"; inboxId: string }
  /** The window's answer to a `tabs_request`; null tabs when it could not read its layout. */
  | { type: "tabs_answer"; requestId: string; tabs: WindowTabs | null }
  /** The window's answer to an `all_tabs_request`; null when it failed. */
  | { type: "all_tabs_answer"; requestId: string; tabs: ListedTab[] | null }
  /** The window's answer to a `tabs_command_request`; a null result when it failed unexpectedly. */
  | { type: "tabs_command_answer"; requestId: string; result: TabsCommandResult | null }
  // Notifications
  | { type: "notification_dismiss"; id: string }
  | { type: "notification_dismiss_panel"; panelId: string }
  | { type: "notifications_clear" }
  /**
   * A browser panel's page showed a notification; it replaces the site's earlier one with the same
   * tag in the same worktree (or Home).
   */
  | {
      type: "browser_notification_show";
      source: BrowserNotificationSource;
      title: string;
      body?: string;
    };

/**
 * The query parameter of a worktree language-server socket asking for a server started afresh,
 * not one kept running from an earlier socket: the user restarts the servers (see
 * `stdio-lsp-manager.ts`).
 */
export const LSP_FRESH_SERVER_PARAM = "fresh";

// Close codes of a language-server socket, which tell the client whether to reconnect (see
// `lsp-connection.ts`).

/**
 * Another connection (another window) took over the worktree's server. Final: reconnecting would
 * take it back, and the other window would then do the same.
 */
export const LSP_REPLACED_CLOSE_CODE = 4000;
/** The server could not start (no binary, or it cannot be executed). Final until the user retries. */
export const LSP_START_FAILED_CLOSE_CODE = 4001;
/** Loxel restarts the server (a different binary was picked); the client reconnects at once. */
export const LSP_RESTART_CLOSE_CODE = 4002;
/**
 * The server process exited on its own (crash, out of memory, killed outside Loxel); the client
 * reconnects with backoff.
 */
export const LSP_EXITED_CLOSE_CODE = 4003;
