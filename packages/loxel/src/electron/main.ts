import { type ChildProcess, type StdioOptions, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Duplex, type Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

import {
  Menu,
  app,
  BrowserWindow,
  dialog,
  powerMonitor,
  type Session,
  session,
  shell,
  type WebFrameMain,
  webContents,
} from "electron";
import { z } from "zod";

import {
  DEFAULT_WHEN_QUITTING,
  type WhenQuitting,
  WhenQuittingSchema,
} from "../lib/quit-terminals";
import {
  APP_ORIGIN,
  APP_URL,
  SERVER_PORT,
  SERVER_URL,
  serverAuthorization,
  authorizeWindowRequests,
  followServerChannel,
  serverFetch,
  serverHasListened,
  setServerStartedByHand,
  whenServerListening,
} from "./app-server";
import { getDek, initDek } from "./dek";
import {
  DEMO_INSTANCE,
  DEMO_WINDOW_SIZE,
  IS_DEMO,
  IS_DEMO_HIDDEN,
  IS_DEV,
  LAUNCH_ENV,
} from "./env";

/**
 * The server this process started, which lives exactly as long as the app. Null while a crashed
 * server waits to restart, and in dev when an already-running dev server is used.
 */
let serverProcess: ChildProcess | null = null;

/** The app's channel to `serverProcess` (parent-channel-protocol.ts). */
let serverChannel: Writable | null = null;

/** Set once the app quits, so the server's exit is not taken for a crash. */
let stoppingServer = false;

/** Consecutive crash count for the restart backoff. */
let serverCrashCount = 0;

/** Pending delayed restart of a crashed server, so only one restart is ever in flight. */
let serverRestartTimer: ReturnType<typeof setTimeout> | null = null;

/** When the current server process was spawned. */
let serverStartedAt = 0;

const SERVER_MAX_CRASH_RESTARTS = 3;

/** A server that stayed up this long before crashing gets a fresh retry budget. */
const SERVER_STABLE_UPTIME_MS = 60_000;

/** Whether the Cmd (Meta) key is currently held. Tracked via before-input-event on all webContents. */
let metaKeyHeld = false;

import type { PromoteLayoutBody } from "../api/layout-promote-model";
import { newSessionSecret } from "../app-session";
import { type LoxelLink, isLoxelUrl, parseLoxelLink } from "../loxel-link";
import { type OpenRequest, requestOpen } from "../open-request";
import {
  PARENT_CHANNEL_FD,
  STOPPING_SERVER_WAIT_MS,
  type ShutdownTerminals,
  encodeParentMessage,
} from "../parent-channel-protocol";
import { persistedWhenQuitting } from "../server/persisted-settings";
import { isHttpUrl } from "../url-utils";
import { guardAppNavigation } from "./app-navigation";
import {
  installAppUpdater,
  isInstallingUpdate,
  scheduleAutomaticUpdateCheck,
  terminalsForUpdateInstall,
} from "./app-updater";
import {
  appWindowList,
  isAppWindow,
  lastUsedAppWindow,
  onAppWindowMessage,
  registerAppWindow,
} from "./app-windows";
import { installClientCertificatePicker } from "./browser-client-certificates";
import { installBrowserControl } from "./browser-control";
import { installBrowserDownloads } from "./browser-downloads";
import { requestExternalApp } from "./browser-external-apps";
import { installBrowserFavicons } from "./browser-favicons";
import { requestFileAccess } from "./browser-file-access";
import { installLocalNetworkAccess, localNetworkPermitted } from "./browser-local-network";
import { handleWebviewLoxelLinks, installLoxelLinks } from "./browser-loxel-links";
import {
  checkMediaPermission,
  installBrowserMedia,
  requestMediaPermission,
  trackWebviewMedia,
} from "./browser-media";
import { installBrowserNotifications, trackWebviewNotifications } from "./browser-notifications";
import { installBrowserPageLifecycle } from "./browser-page-lifecycle";
import { BROWSER_PARTITION, isIncognitoSession } from "./browser-partition";
import { installBrowserPermissions } from "./browser-permissions";
import { installSiteAccess, trackWebviewSiteAccess } from "./browser-site-access";
import { installDefaultBrowser } from "./default-browser";
import {
  installPointerLockReports,
  noteExclusiveAccessGrant,
  noteWindowFocused,
  trackWebviewExclusiveAccess,
} from "./exclusive-access";
import {
  currentIncognitoSession,
  incognitoPartition,
  installIncognitoSessions,
} from "./incognito-session";
import {
  APP_QUIT_ENDING_TERMINALS,
  APP_QUIT_KEEPING_TERMINALS,
  APP_RESTART,
  GET_WINDOW_FULL_SCREEN,
  OPEN_IN_BROWSER_TAB,
  SET_DOCK_BADGE,
  SET_WHEN_QUITTING,
  WINDOW_FOCUS_CHANGE,
  WINDOW_FULL_SCREEN_CHANGE,
} from "./ipc-channels";
import { installJavaScriptDialogs, trackWebviewDialogs } from "./javascript-dialogs";
import { LayoutWindows } from "./layout-windows";
import { localFontsCheckHandler } from "./local-fonts-permission";
import { startMainProcessMonitor } from "./main-perf-monitor";
import { applyPersistedTheme, installNativeTheme, windowBackgroundColor } from "./native-theme";
import { installOSLoxelLinks, showLinkFromOS, trackOSLoxelLinks } from "./os-loxel-links";
import {
  ASK,
  QUIT,
  QUIT_KEEPING_TERMINALS,
  type QuitPlan,
  QuitPlans,
  RESTART,
  planAtWillQuit,
  unplannedQuit,
} from "./quit-plan";
import { askBeforeQuitting, bringQuitQuestionToFront } from "./quit-question";
import {
  installServiceWorkerNotifications,
  trackWebviewFocus,
} from "./service-worker-notifications";
import { readLaunchSettings } from "./settings-row";
import {
  type BrowserPanelFrame,
  configurePasskeys,
  installAccountChooser,
  installHybridQrCode,
} from "./webauthn";
import { secureWebviewAttach } from "./webview-attach";
import { installWebviewCopyImage } from "./webview-copy-image";
import { forwardWebviewKeystrokes, installWebviewKeystrokeForwarding } from "./webview-keystrokes";
import { handleWebviewWindowOpens } from "./webview-new-tabs";

/** Send a URL to the focused window's renderer to open in a browser panel tab. */
function openInBrowserTab(url: string): void {
  BrowserWindow.getFocusedWindow()?.webContents.send(OPEN_IN_BROWSER_TAB, url);
}

/** Open a web link outside Loxel's windows: the system browser, or a browser panel with Cmd held. */
function openLinkOutside(url: string): void {
  if (metaKeyHeld) {
    openInBrowserTab(url);
  } else {
    void shell.openExternal(url);
  }
}

const VersionSchema = z.object({
  appOwned: z.boolean().optional(),
  shuttingDown: z.boolean().optional(),
});

/**
 * The Loxel server answering on the well-known port, or null when none does. `appOwned`: a desktop
 * app started it, so it goes away with that app. `shuttingDown`: it is about to exit.
 */
async function probeServer(): Promise<{ appOwned: boolean; shuttingDown: boolean } | null> {
  try {
    const res = await fetch(`${SERVER_URL}/api/version`, { signal: AbortSignal.timeout(1000) });
    if (!res.ok) return null;
    const parsed = VersionSchema.safeParse(await res.json());
    return {
      appOwned: parsed.success && parsed.data.appOwned === true,
      shuttingDown: parsed.success && parsed.data.shuttingDown === true,
    };
  } catch {
    return null;
  }
}

async function isServerRunning(): Promise<boolean> {
  return (await probeServer()) !== null;
}

/** Stdin for the key, stdout, stderr, and the app's channel to the server (`PARENT_CHANNEL_FD`). */
function serverStdio(): StdioOptions {
  return ["pipe", "pipe", "pipe", "pipe"];
}

/** Start the server; resolves once it says it is listening (see `followServerChannel`). */
function startServer(): Promise<void> {
  serverStartedAt = Date.now();
  // The server exits on its own if this process dies without stopping it.
  const env = { ...LAUNCH_ENV, LOXEL_PARENT_PID: String(process.pid) };
  const child = IS_DEV
    ? // In dev, spawn bun running the server source directly
      spawn("bun", ["run", "src/server/index.ts"], {
        cwd: path.resolve(import.meta.dirname, "../.."),
        env: { ...env, LOXEL_DEV: "1" },
        stdio: serverStdio(),
      })
    : IS_DEMO && !app.isPackaged
      ? // A demo from the source tree: the server's source, serving the renderer built beside this file
        spawn("bun", ["run", "src/server/index.ts"], {
          cwd: path.resolve(import.meta.dirname, "../.."),
          env: { ...env, LOXEL_STATIC_DIR: path.resolve(import.meta.dirname, "../renderer") },
          stdio: serverStdio(),
        })
      : spawn(path.join(process.resourcesPath, "loxel-server"), [], {
          env: { ...env, LOXEL_STATIC_DIR: path.join(process.resourcesPath, "renderer") },
          stdio: serverStdio(),
        });
  const { stdin, stdout, stderr } = child;
  const channel = child.stdio[PARENT_CHANNEL_FD];
  if (!stdin || !stdout || !stderr || !(channel instanceof Duplex)) {
    child.kill();
    throw new Error("The server was started without its pipes");
  }
  serverProcess = child;
  serverChannel = channel;
  setServerStartedByHand(false);
  channel.on("error", () => {});
  // Each server its own secret, so one that reached anything else on the port is never accepted.
  const secret = newSessionSecret();
  const exited = new Promise<number | null>((resolve) => {
    child.once("exit", resolve);
  });
  const listening = followServerChannel(channel, secret, exited);
  // First on the channel: the server serves nothing over TCP until it has the secret.
  // The open windows too: a server restarting after a crash keeps their layout session rows.
  channel.write(
    encodeParentMessage({ type: "session", secret, windowIds: layoutWindows.openWindowIds() }),
  );
  // A binary that cannot be run (missing, not executable) fails here, after the spawn returned.
  child.on("error", (err) => {
    console.error("[electron] Could not start the server:", err);
  });

  // The demo server uses a fixed key (it holds no real secrets), so no keychain prompt.
  const dekBase64 = IS_DEMO ? null : getDek();
  stdin.on("error", () => {});
  // Closing stdin without a key tells the server that secret storage is unavailable.
  if (dekBase64) stdin.write(dekBase64 + "\n");
  stdin.end();

  stdout.on("data", (data: Buffer) => {
    process.stdout.write(data);
  });
  stderr.on("data", (data: Buffer) => {
    process.stderr.write(data);
  });
  child.on("exit", (code, signal) => {
    console.log(`[electron] Server exited with code ${code}${signal ? ` (${signal})` : ""}`);
    // Only the current server's exit counts: an earlier one's must not drop its replacement.
    if (serverProcess !== child) return;
    serverProcess = null;
    serverChannel = null;
    if (!stoppingServer && serverHasListened()) scheduleServerRestart();
  });
  return listening;
}

/**
 * Restart a crashed server with linear backoff (1s, 2s, 3s). After SERVER_MAX_CRASH_RESTARTS
 * consecutive quick crashes, give up and quit: the app cannot work without its server.
 */
function scheduleServerRestart(): void {
  if (serverRestartTimer) return;
  if (Date.now() - serverStartedAt >= SERVER_STABLE_UPTIME_MS) serverCrashCount = 0;

  serverCrashCount++;
  if (serverCrashCount > SERVER_MAX_CRASH_RESTARTS) {
    console.error(`[electron] Server crashed ${SERVER_MAX_CRASH_RESTARTS} times, giving up`);
    dialog.showErrorBox(
      "Loxel Stopped Working",
      `Loxel's server crashed ${SERVER_MAX_CRASH_RESTARTS} times in a row. Open Loxel again to restart it.`,
    );
    quitApp(QUIT);
    return;
  }

  const delayMs = serverCrashCount * 1000;
  console.log(
    `[electron] Server crashed (attempt ${serverCrashCount}/${SERVER_MAX_CRASH_RESTARTS}), restarting in ${delayMs}ms...`,
  );
  serverRestartTimer = setTimeout(() => {
    serverRestartTimer = null;
    if (stoppingServer || serverProcess) return;
    void startServer();
  }, delayMs);
}

/** Cancel a pending crash restart; true when there was one. */
function cancelServerRestart(): boolean {
  if (!serverRestartTimer) return false;
  clearTimeout(serverRestartTimer);
  serverRestartTimer = null;
  return true;
}

function isLocal(url: string): boolean {
  try {
    return new URL(url).origin === APP_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * Tracks in-flight promote calls so window creation can await them — prevents the
 * race where a new (now-solo) window opens and reads stale canonical before the
 * previous window's promote lands.
 */
const pendingPromotes = new Set<Promise<unknown>>();

/** Which windows are open, and in what order closed windows' layouts are promoted. */
const layoutWindows = new LayoutWindows();

/**
 * Whether a quit is closing the windows: Squirrel's update install, or a quit `before-quit` let
 * through. Their layouts are promoted together once the last of them has closed.
 */
let quitClosingWindows = false;

/**
 * Tell the server these windows' session-scoped layouts are now canonical, applied in order so
 * the last one wins.
 */
function promoteLayouts(windowIds: string[]): void {
  if (windowIds.length === 0) return;
  const body: PromoteLayoutBody = { windowIds };
  const p = (async () => {
    try {
      const res = await serverFetch("/api/layout/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        console.warn(`[electron] Layout promote returned HTTP ${res.status} for ${windowIds}`);
      }
    } catch (err) {
      // Server's orphan recovery on next boot will clean this up.
      console.warn(`[electron] Layout promote failed for ${windowIds}:`, err);
    }
  })();
  pendingPromotes.add(p);
  void p.finally(() => pendingPromotes.delete(p));
}

async function createWindow(): Promise<BrowserWindow> {
  // A window opening means no quit is closing the windows (one was cancelled): promote the ones
  // it closed now rather than with a quit that will not come.
  quitClosingWindows = false;
  promoteLayouts(layoutWindows.takeHeld());
  // Drain any in-flight promotes so the new window's first read sees fresh canonical state.
  if (pendingPromotes.size > 0) {
    await Promise.allSettled(pendingPromotes);
  }

  const windowId = crypto.randomUUID();
  // Open from here on, before anything awaits: a server started from now on keeps its rows.
  layoutWindows.opened(windowId);
  // Whether *no other* loxel windows are alive at the moment of creation.
  // The renderer uses this to decide whether to restore the canonical layout
  // (first window) or start with the default (additional window).
  const isFirstWindow = appWindowList().length === 0;

  const win = new BrowserWindow({
    // A demo window has the size of the site's screenshots.
    // Larger than a laptop's screen is fine: a demo window is captured, not looked at.
    ...(IS_DEMO
      ? { ...DEMO_WINDOW_SIZE, enableLargerThanScreen: true }
      : { width: 1400, height: 900 }),
    ...(IS_DEMO_HIDDEN ? { show: false, opacity: 0 } : {}),
    title: "Loxel",
    titleBarStyle: "hiddenInset",
    tabbingIdentifier: "loxel",
    trafficLightPosition: { x: 12, y: 9 },
    // A click on a backgrounded window also reaches the renderer, so the clicked panel takes
    // focus on the same click that activates the window.
    acceptFirstMouse: true,
    // Painted until the renderer applies the theme, so a window does not flash the other one.
    backgroundColor: windowBackgroundColor(),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      preload: path.join(import.meta.dirname, "preload.cjs"),
      additionalArguments: [
        `--loxel-window-id=${windowId}`,
        `--loxel-is-first-window=${isFirstWindow ? "1" : "0"}`,
      ],
    },
  });

  registerAppWindow(win);

  if (IS_DEMO_HIDDEN) {
    win.setIgnoreMouseEvents(true);
    win.showInactive();
  }

  // When the BrowserWindow is gone, ask the server to promote this window's
  // session-scoped layout to canonical so the next solo window restores it: at once, or with the
  // other windows a quit closes.
  win.on("closed", () => {
    promoteLayouts(layoutWindows.closed(windowId, quitClosingWindows || isInstallingUpdate()));
  });

  // Reset meta key tracking when the window loses focus (e.g. Cmd+Tab away).
  // Without this, metaKeyHeld stays true because the keyUp never fires.
  win.on("blur", () => {
    metaKeyHeld = false;
    win.webContents.send(WINDOW_FOCUS_CHANGE, false);
  });
  win.on("focus", () => {
    layoutWindows.focused(windowId);
    win.webContents.send(WINDOW_FOCUS_CHANGE, true);
    noteWindowFocused(win.webContents);
  });
  win.on("enter-full-screen", () => {
    win.webContents.send(WINDOW_FULL_SCREEN_CHANGE, true);
  });
  win.on("leave-full-screen", () => {
    win.webContents.send(WINDOW_FULL_SCREEN_CHANGE, false);
  });

  win.loadURL(APP_URL);

  return win;
}

/**
 * Stop the server as the app quits, ending or keeping the terminals. It finishes shutting down on
 * its own after the app exits: the message is in the pipe before the app closes its end. Between
 * a crash and its restart there is no server, and the terminal hosts would keep the shells only
 * for their grace period: a server is started to carry the quit to them, which it does as soon as
 * it has found them.
 */
function stopServer(terminals: ShutdownTerminals): void {
  stoppingServer = true;
  if (cancelServerRestart()) startServerToStop();
  const channel = serverChannel;
  serverProcess = null;
  serverChannel = null;
  if (!channel) return;
  console.log(`[electron] Stopping the server (terminals: ${terminals})`);
  channel.end(encodeParentMessage({ type: "shutdown", terminals }));
}

/**
 * Start a server only to hand it the quit. One that cannot start (its pipes missing here, or its
 * binary, reported by the child's `error` event) leaves the shells their grace period.
 */
function startServerToStop(): void {
  try {
    void startServer();
  } catch (err) {
    console.error("[electron] Could not start a server to carry the quit to the terminals:", err);
  }
}

/**
 * Apply the persisted settings main follows before any window has reported them: the theme the
 * first window opens in, and "When quitting Loxel". Unread (`undefined`), both keep their defaults.
 */
function applyLaunchSettings(raw: string | null | undefined): void {
  if (raw === undefined) return;
  applyPersistedTheme(raw);
  whenQuitting = persistedWhenQuitting(raw);
  buildAppMenu();
}

/** The window to ask in before a quit: the focused one of Loxel's own, or else any of them. */
function windowToAskIn(): BrowserWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow();
  if (focused && isAppWindow(focused)) return focused;
  return appWindowList()[0];
}

/** The quit under way: Quit, Quit and Keep Terminals or Restart Loxel. */
const quitPlans = new QuitPlans();

/** Quit the app following `plan`. */
function quitApp(plan: QuitPlan): void {
  quitPlans.request(plan);
  app.quit();
}

/**
 * The "When quitting Loxel" setting: what Quit Loxel, the Dock's Quit and logout do to the
 * terminals. Read from the persisted settings at launch, then as each window's renderer reports it.
 */
let whenQuitting: WhenQuitting = DEFAULT_WHEN_QUITTING;

/**
 * When macOS last said it is logging out, shutting down or restarting, whose quit must not wait on
 * a question. Another app can still cancel a logout, and no event says so: after a minute, a quit is
 * the user's again.
 */
let poweringOffAt: number | null = null;
const POWER_OFF_QUIT_WINDOW_MS = 60_000;

function systemPoweringOff(): boolean {
  return poweringOffAt !== null && Date.now() - poweringOffAt < POWER_OFF_QUIT_WINDOW_MS;
}

/** The question asked before a quit, while the user (or the terminals' listing) has not answered. */
let quitQuestion: AbortController | null = null;

/**
 * What a quit that names no plan does (Quit Loxel, the Dock): the setting's plan, or the question
 * first. An update install decides the terminals itself, and logout must not be held up. A hidden
 * demo has no one to answer, and its driver quits it.
 */
function unplannedQuitPlan(): QuitPlan | typeof ASK {
  const canAsk = !systemPoweringOff() && !isInstallingUpdate() && !IS_DEMO_HIDDEN;
  return unplannedQuit(whenQuitting, canAsk);
}

/**
 * Ask before quitting, then quit with the plan the user chose. A second ⌘Q meanwhile brings the
 * question to the front again rather than asking twice.
 */
function askThenQuit(): void {
  if (quitQuestion) {
    bringQuitQuestionToFront();
    return;
  }
  const controller = new AbortController();
  quitQuestion = controller;
  askBeforeQuitting({ window: windowToAskIn, signal: controller.signal })
    .catch((err: unknown) => {
      // Nothing was answered: keep the terminals, which the next launch reattaches, rather than
      // end programs the user was to be asked about.
      console.error(
        "[electron] Could not ask before quitting; quitting keeping the terminals",
        err,
      );
      return "keep" as const;
    })
    .then((answer) => {
      if (quitQuestion === controller) quitQuestion = null;
      if (answer === "end") quitApp(QUIT);
      else if (answer === "keep") quitApp(QUIT_KEEPING_TERMINALS);
    });
}

/**
 * Squirrel can replace only an app it can write to. One opened straight from the disk image, or
 * one macOS runs from a read-only copy because it was never moved after downloading, cannot be.
 */
function canReplaceAppBundle(): boolean {
  const bundle = path.resolve(app.getPath("exe"), "../../..");
  try {
    fs.accessSync(bundle, fs.constants.W_OK);
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Offer to move an app that could not update itself into /Applications. True when it moved:
 * Electron then quits this copy and launches the moved one, so startup must stop here.
 */
async function offerMoveToApplications(): Promise<boolean> {
  if (process.platform !== "darwin" || !app.isPackaged) return false;
  if (app.isInApplicationsFolder() || canReplaceAppBundle()) return false;
  const { response } = await dialog.showMessageBox({
    type: "question",
    message: "Move Loxel to the Applications folder?",
    detail: "Loxel can install updates only from a folder it can change.",
    buttons: ["Move to Applications", "Not Now"],
    defaultId: 0,
    cancelId: 1,
  });
  if (response !== 0) return false;
  try {
    return app.moveToApplicationsFolder();
  } catch (err) {
    dialog.showErrorBox("Cannot Move Loxel", String(err));
    return false;
  }
}

// --- Custom menu ---
// Replace Electron's default menu to control which accelerators Electron intercepts.
// Cmd+W is left out so the renderer's keybinding system handles it (close tab, not window).

/** Zoom level step of Electron's zoomIn/zoomOut roles; one level is a factor of 1.2. */
const ZOOM_STEP = 0.5;
/** Chromium's zoom range, 25%..500%, as zoom levels. */
const ZOOM_LEVEL_MIN = Math.log(0.25) / Math.log(1.2);
const ZOOM_LEVEL_MAX = Math.log(5) / Math.log(1.2);

/** Zoom the focused window's page by `delta` levels, or reset it when `delta` is null. */
function setAppZoom(delta: number | null): void {
  const contents = BrowserWindow.getFocusedWindow()?.webContents;
  if (!contents) return;
  const next = delta === null ? 0 : contents.getZoomLevel() + delta;
  contents.setZoomLevel(Math.min(ZOOM_LEVEL_MAX, Math.max(ZOOM_LEVEL_MIN, next)));
}

function buildAppMenu(): void {
  const isMac = process.platform === "darwin";

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" as const },
              { type: "separator" as const },
              { role: "hide" as const },
              { role: "hideOthers" as const },
              { role: "unhide" as const },
              { type: "separator" as const },
              { label: "Restart Loxel", click: () => quitApp(RESTART) },
              // Names no plan, like the Dock's Quit: it follows "When quitting Loxel" (see
              // `before-quit`).
              { role: "quit" as const },
              // Electron's menus have no NSMenuItem alternate (macOS's ⌥ "Quit and Keep Windows"),
              // so this is an item of its own, on the same key with ⌥: the quit Quit Loxel is not.
              whenQuitting === "keep"
                ? {
                    label: "Quit and End Terminals",
                    accelerator: "Alt+Cmd+Q",
                    click: () => quitApp(QUIT),
                  }
                : {
                    label: "Quit and Keep Terminals",
                    accelerator: "Alt+Cmd+Q",
                    click: () => quitApp(QUIT_KEEPING_TERMINALS),
                  },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        {
          label: "New Window",
          // ⇧⌘N is New Incognito Tab, in the renderer: macOS menus take their keys before the page.
          accelerator: "Alt+CmdOrCtrl+N",
          click: () => {
            openNewWindow();
          },
        },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        // Not the forceReload role: its ⇧⌘R is Rename Tab, or a focused browser panel's hard refresh,
        // in the renderer, and macOS menus take their keys before the page
        // (`registerAccelerator: false` is ignored there).
        ...(IS_DEV
          ? [
              { role: "reload" as const },
              {
                label: "Force Reload",
                click: () => BrowserWindow.getFocusedWindow()?.webContents.reloadIgnoringCache(),
              },
            ]
          : []),
        { role: "toggleDevTools" },
        { type: "separator" },
        // Not the zoom roles: those act on the focused webContents, which is a browser panel's
        // <webview> whenever one has keyboard focus, so Cmd+/- would zoom that page instead of
        // the app. Always zoom the focused window's own page.
        { label: "Actual Size", accelerator: "CmdOrCtrl+0", click: () => setAppZoom(null) },
        { label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: () => setAppZoom(ZOOM_STEP) },
        // Cmd+= is the unshifted key of Cmd+Plus; a hidden duplicate makes it work too.
        {
          label: "Zoom In",
          accelerator: "CmdOrCtrl+=",
          visible: false,
          click: () => setAppZoom(ZOOM_STEP),
        },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => setAppZoom(-ZOOM_STEP) },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Window",
      // The window role makes this the app's Windows menu (NSApp.windowsMenu), where macOS adds
      // its window tiling items (Fill, Move & Resize) and their fn⌃ shortcuts. Without it the
      // system shortcuts match no menu item and do nothing.
      role: "window",
      submenu: [{ role: "minimize" }, ...(isMac ? [{ role: "zoom" as const }] : [])],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// --- Webview error handling ---
// Webview navigation can produce ERR_ABORTED (-3) rejections in the main process when a load
// is interrupted (redirects, user navigating away, webview destroyed during layout changes).
// These are benign — suppress them instead of letting them appear as unhandled rejections.
process.on("unhandledRejection", (reason) => {
  if (reason instanceof Error && "errno" in reason && (reason as { errno: number }).errno === -3) {
    return;
  }
  console.error("[electron] Unhandled rejection:", reason);
});

process.on("uncaughtException", (err) => {
  console.error("[electron] Uncaught exception:", err);
});

// --- Webview security ---
// Lock down all web contents (including webviews spawned by pages in the browser panel).
// See: https://www.electronjs.org/docs/latest/tutorial/security#12-verify-webview-options-before-creation
app.on("web-contents-created", (_, contents) => {
  // Track Cmd key state across all webContents (main window + webviews).
  contents.on("before-input-event", (_, input) => {
    if (input.key === "Meta") {
      metaKeyHeld = input.type === "keyDown";
    }
  });
  trackOSLoxelLinks(contents);
  forwardWebviewKeystrokes(contents);
  trackWebviewDialogs(contents);
  trackWebviewNotifications(contents);
  trackWebviewMedia(contents);
  trackWebviewSiteAccess(contents);
  trackWebviewFocus(contents);
  trackWebviewExclusiveAccess(contents);

  handleWebviewLoxelLinks(contents);

  if (contents.getType() === "webview") {
    // New tabs and windows a browser panel's page opens become browser tabs next to it, and its
    // popups child windows. Each webview gets its own webContents, so mainWindow's handler
    // doesn't cover them.
    handleWebviewWindowOpens(contents);
  } else if (contents.getType() === "window" && contents.session === session.defaultSession) {
    // Loxel's windows, and any other window of their session, stay on the app's page. DevTools
    // (type "remote") keeps the deny-all handler below.
    guardAppNavigation(contents, APP_URL, {
      openAppWindow: openNewWindow,
      openOutside: openLinkOutside,
    });
  } else {
    // Never let other web contents create windows: open their links in the system browser
    // (or a browser panel tab when Cmd is held). webview-new-tabs.ts replaces this for browser
    // panel popups.
    contents.setWindowOpenHandler(({ url }) => {
      if (!isLocal(url) && isHttpUrl(url)) openLinkOutside(url);
      return { action: "deny" };
    });
  }

  // Lock down every webview's preferences, whatever its element asks for.
  contents.on("will-attach-webview", (event, webPreferences, params) => {
    if (!secureWebviewAttach(webPreferences, params, incognitoPartition)) event.preventDefault();
  });
});

// --- App lifecycle ---

/** The server start in flight, which every caller joins so the app never spawns two servers. */
let serverStarting: Promise<void> | null = null;

/**
 * Start the app's server and wait until it says it is listening, or join the start already in
 * flight. A server already answering on the port that an app started is one a previous run left
 * shutting down (in dev, also the one an Electron that just restarted on a main-process rebuild
 * leaves behind), so launch waits for it to go. Any other server on the port was not started by an
 * app: in dev, a dev server started by hand (`pnpm run dev:server`), which the app uses instead; in
 * production, one from an earlier version or started by hand, which can stay up for minutes, so
 * launch fails.
 */
function startAppServer(): Promise<void> {
  serverStarting ??= (async () => {
    const running = await probeServer();
    if (running && !running.appOwned && !running.shuttingDown) {
      if (IS_DEV) {
        console.log(`[electron] Using the dev server already running on port ${SERVER_PORT}`);
        setServerStartedByHand(true);
        return;
      }
      throw new Error(
        `A Loxel server this app did not start is running on port ${SERVER_PORT}: one from an earlier version, which shuts down within 5 minutes of its last window closing, or one started by hand. Open Loxel again once it has stopped.`,
      );
    }
    if (running) await waitForServerToStop();
    await startServer();
  })().finally(() => {
    serverStarting = null;
  });
  return serverStarting;
}

async function waitForServerToStop(): Promise<void> {
  const deadline = Date.now() + STOPPING_SERVER_WAIT_MS;
  while (await isServerRunning()) {
    if (Date.now() > deadline) {
      throw new Error(
        `Another Loxel server is running on port ${SERVER_PORT}. Quit it, then open Loxel again.`,
      );
    }
    await sleep(250);
  }
}

// macOS: "New Window" in dock right-click menu
if (process.platform === "darwin") {
  app.dock?.setMenu(
    Menu.buildFromTemplate([
      {
        label: "New Window",
        click: () => {
          openNewWindow();
        },
      },
    ]),
  );
}

installWebviewKeystrokeForwarding();
installWebviewCopyImage();
installBrowserPageLifecycle();
installJavaScriptDialogs();
installNativeTheme();
installBrowserNotifications();
installBrowserMedia();
installSiteAccess();
installLoxelLinks();
installOSLoxelLinks();
installBrowserControl();
installPointerLockReports();

// Sync so the first render is right: a window can open straight into a fullscreen space.
onAppWindowMessage(GET_WINDOW_FULL_SCREEN, (event) => {
  event.returnValue = BrowserWindow.fromWebContents(event.sender)?.isFullScreen() ?? false;
});

// macOS: show notification count on dock icon
onAppWindowMessage(SET_DOCK_BADGE, (_event, count: unknown) => {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return;
  app.dock?.setBadge(count > 0 ? String(count) : "");
});

// The command palette's quits and Restart Loxel, the same as the app menu's.
onAppWindowMessage(APP_QUIT_KEEPING_TERMINALS, () => quitApp(QUIT_KEEPING_TERMINALS));
onAppWindowMessage(APP_QUIT_ENDING_TERMINALS, () => quitApp(QUIT));
onAppWindowMessage(APP_RESTART, () => quitApp(RESTART));

// The menu offers on ⌥⌘Q the quit that Quit Loxel is not, so it changes with the setting.
onAppWindowMessage(SET_WHEN_QUITTING, (_event, value: unknown) => {
  const parsed = WhenQuittingSchema.safeParse(value);
  if (!parsed.success || parsed.data === whenQuitting) return;
  whenQuitting = parsed.data;
  buildAppMenu();
});

// macOS: support native window tabbing (View > Merge All Windows / "+" tab button)
app.on("new-window-for-tab", () => {
  openNewWindow();
});

/**
 * Wait until the server is listening. One restarting after a crash is waited for; in dev, a dev
 * server started by hand is used while it runs, and once it has shut down (it does when idle) is
 * replaced by one this app starts.
 */
async function serverReady(): Promise<void> {
  if (serverStarting) {
    await serverStarting;
    return;
  }
  if (serverProcess || serverRestartTimer) {
    await whenServerListening();
    return;
  }
  await startAppServer();
}

/**
 * Open one more window (New Window, a native window tab) once the server answers. Before startup
 * has opened the first window there is nothing to add to: startup opens it.
 */
function openNewWindow(): void {
  if (launchOpens !== null) return;
  serverReady()
    .then(() => createWindow())
    .catch((err: unknown) => dialog.showErrorBox("Cannot Open a Window", String(err)));
}

let windowStarting: Promise<void> | null = null;

/**
 * Open a window if none is (macOS keeps running with all windows closed), once the server answers:
 * it may be restarting after a crash. Concurrent callers share the one window. A page's popup, which
 * can outlive the window it came from, doesn't count.
 */
function ensureWindow(): Promise<void> {
  if (appWindowList().length > 0) return Promise.resolve();
  windowStarting ??= (async () => {
    await serverReady();
    await createWindow();
  })().finally(() => {
    windowStarting = null;
  });
  return windowStarting;
}

// --- Files, folders and links opened with Loxel ---
// macOS hands the app files and folders opened with it (Finder "Open With", drops on the Dock
// icon, `open -a Loxel <path>`) as open-file events, and web links, once Loxel is the default
// browser, as open-url events. Those that launch the app arrive before it is ready, so they wait
// for the startup window. The server sends each to the window in use.

/** Something macOS asked Loxel to open, and how to name it (short, and in full) if that fails. */
interface OsOpen {
  request: OpenRequest;
  label: string;
  target: string;
}

/** Opens received before the startup window exists; null once it does. */
let launchOpens: OsOpen[] | null = [];
/** Opens run one at a time so several open in the order macOS sent them. */
let openQueue = Promise.resolve();

function openFromOS({ request, label, target }: OsOpen): void {
  openQueue = openQueue.then(async () => {
    try {
      await ensureWindow();
      await requestOpen(SERVER_URL, request, { headers: serverAuthorization() });
    } catch (err) {
      console.error(`[electron] Failed to open ${label}:`, err);
      void dialog.showMessageBox({
        type: "error",
        message: `Cannot open ${label}`,
        detail: `${target}\n\n${err instanceof Error ? err.message : String(err)}`,
      });
    }
  });
}

function receiveOpenFromOS(open: OsOpen): void {
  if (launchOpens) launchOpens.push(open);
  else openFromOS(open);
}

/** The last `loxel:` URL's link (null if it is none) received before the startup window exists. */
let launchLink: { link: LoxelLink | null } | null = null;

function receiveLinkFromOS(link: LoxelLink | null): void {
  if (!link) console.warn("[electron] Refused a loxel: URL of an unknown form");
  if (launchOpens) launchLink = { link };
  else showInLastUsedWindow(link);
}

/** Show what a link names in the window in use, opening one if there is none. */
function showInLastUsedWindow(link: LoxelLink | null): void {
  const win = lastUsedAppWindow();
  if (!win) {
    ensureWindow().then(() => showInLastUsedWindow(link), showStartupError);
    return;
  }
  // First: the window must take no key once it is in front.
  showLinkFromOS(win.webContents, link);
  if (win.isMinimized()) win.restore();
}

app.on("open-file", (event, filePath) => {
  event.preventDefault();
  receiveOpenFromOS({ request: { filePath }, label: path.basename(filePath), target: filePath });
});

// A link opened with Loxel as the browser goes straight to a browser panel at that URL: of the
// worktree the window in use shows, else of Home. No `wtPath`, so the server picks the window.
// A `loxel://` link to a worktree or tab has nothing to open: the window in use shows it.
app.on("open-url", (event, url) => {
  event.preventDefault();
  if (isLoxelUrl(url)) {
    receiveLinkFromOS(parseLoxelLink(url));
    return;
  }
  if (!isHttpUrl(url)) return;
  receiveOpenFromOS({ request: { url }, label: "the link", target: url });
});

/** The window showing a webview frame, or the best guess once the frame is gone. */
function windowForFrame(frame: WebFrameMain | null): BrowserWindow | undefined {
  const contents = frame ? webContents.fromFrame(frame) : undefined;
  const host = contents?.hostWebContents ?? contents;
  return (
    (host && BrowserWindow.fromWebContents(host)) ??
    BrowserWindow.getFocusedWindow() ??
    BrowserWindow.getAllWindows()[0]
  );
}

/** The browser panel showing a frame: its webview and the window renderer hosting it. */
function browserPanelFrame(frame: WebFrameMain): BrowserPanelFrame | null {
  const contents = webContents.fromFrame(frame);
  const host = contents?.hostWebContents;
  if (!contents || !host) return null;
  return {
    webContentsId: contents.id,
    send: (channel, payload) => {
      if (!host.isDestroyed()) host.send(channel, payload);
    },
    isGone: () => contents.isDestroyed(),
    onGone: (callback) => {
      contents.once("destroyed", callback);
      return () => contents.removeListener("destroyed", callback);
    },
  };
}

/** Ask which passkey to use when a site matches several. */
async function promptForAccount(
  frame: WebFrameMain | null,
  relyingPartyId: string,
  labels: string[],
): Promise<number | null> {
  const win = windowForFrame(frame);
  const options: Electron.MessageBoxOptions = {
    type: "question",
    title: "Choose a passkey",
    message: `Which account do you want to use for ${relyingPartyId}?`,
    buttons: [...labels, "Cancel"],
    cancelId: labels.length,
  };
  const { response } = win
    ? await dialog.showMessageBox(win, options)
    : await dialog.showMessageBox(options);
  return response < labels.length ? response : null;
}

// One Electron process per installed app: it owns the server, and Squirrel can replace only a bundle
// no other process runs from. A second launch (`open -n`, or the binary run directly) hands over and
// exits. Packaged builds only: vite-plugin-electron starts a rebuilt dev Electron before the old
// one has exited, which a lock would turn into a quit.
// A dev run keeps its own data directory (Chromium profile and cookies): sharing the installed
// app's while both run makes their databases lock each other and breaks sites in browser panels.
if (IS_DEV) app.setPath("userData", `${app.getPath("userData")}-dev`);
// A demo keeps its data directory apart, so its lock, cookies and settings don't meet the app's.
if (IS_DEMO)
  app.setPath(
    "userData",
    `${app.getPath("userData")} Demo${DEMO_INSTANCE ? ` ${DEMO_INSTANCE}` : ""}`,
  );
// Chromium's Local Network Access checks, which only the patched Electron lets an app turn on
// (PATCHED_ELECTRON.md): a public page's request to this machine or the local network then also
// waits on the browser session's permission check (browser-local-network.ts). Read when the main
// script has run, so it must be set before then.
app.commandLine.appendSwitch(
  "enable-features",
  [app.commandLine.getSwitchValue("enable-features"), "LocalNetworkAccessChecks"]
    .filter(Boolean)
    .join(","),
);
// Browser control's scoped endpoint is the only DevTools protocol access to the browser profile
// (docs/BROWSER_CONTROL_SPEC.md#threat-model). Chromium's own debugging switches would hand any
// local process every page, cookie and Loxel window, so the installed app refuses them. Checked
// while the main script runs, before Chromium opens the port.
const DEBUGGING_SWITCHES = ["remote-debugging-port", "remote-debugging-pipe"];
if (app.isPackaged && DEBUGGING_SWITCHES.some((name) => app.commandLine.hasSwitch(name))) {
  console.error("Loxel does not start with remote debugging. Use `loxel --browser-use` instead.");
  process.exit(1);
}
// A hidden demo is a background app: no Dock icon, no menu bar, never activated.
if (IS_DEMO_HIDDEN) app.setActivationPolicy("accessory");
const isPrimaryInstance = !app.isPackaged || app.requestSingleInstanceLock();
if (!isPrimaryInstance) quitApp(QUIT);

/**
 * Tell the user that Loxel could not start or open its window. A hidden demo has no one to read a
 * dialog, and a modal one would wait forever for a click its driver can't send: it logs the error
 * and exits instead, which its driver sees.
 */
function showStartupError(err: unknown): void {
  if (!IS_DEMO_HIDDEN) {
    dialog.showErrorBox("Startup Error", String(err));
    return;
  }
  console.error("[electron] Startup error:", err);
  stopServer("end");
  app.exit(1);
}

app.on("second-instance", () => {
  // Startup opens the first window; until it has, there is nothing to show.
  if (launchOpens !== null) return;
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
  if (!win) {
    ensureWindow().catch(showStartupError);
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  app.focus({ steal: true });
});

installAppUpdater();
installDefaultBrowser();

app.whenReady().then(async () => {
  if (!isPrimaryInstance) return;
  // Emitted before macOS asks the app to quit for a logout, shutdown or restart.
  powerMonitor.on("shutdown", () => {
    poweringOffAt = Date.now();
  });
  try {
    if (await offerMoveToApplications()) return;
    // Every server spawn reads the key synchronously, so load it before the first one.
    if (!IS_DEMO) await initDek();
    await startAppServer();

    // After `ready`: with a prompt reason, configureWebAuthn writes to Chromium's
    // resource bundle, which only exists once the browser process has started.
    // A no-op unless this is a provisioned macOS build.
    const passkeysEnabled = configurePasskeys({
      platform: process.platform,
      isPackaged: app.isPackaged,
      appPath: app.getAppPath(),
      configureWebAuthn: (options) => app.configureWebAuthn(options),
    });
    if (passkeysEnabled) console.log("[electron] Passkeys enabled for browser panels");
    const browserSession = session.fromPartition(BROWSER_PARTITION);
    // Installed fonts are for Loxel's own window (the font pickers); browser panels never get
    // them, nor any permission outside their short allowlist.
    session.defaultSession.setPermissionCheckHandler(localFontsCheckHandler(isLocal));
    const handleDownloads = installBrowserDownloads();
    // What every browser session gets: the browser partition's now, each incognito one's when an
    // incognito tab first needs it.
    const setUpBrowserSession = (pages: Session) => {
      installAccountChooser(pages, promptForAccount);
      installHybridQrCode(pages, browserPanelFrame);
      installBrowserPermissions(
        pages,
        {
          media: { check: checkMediaPermission, request: requestMediaPermission },
          openExternal: requestExternalApp,
          fileSystem: requestFileAccess,
          localNetwork: (contents, requestingOrigin, embeddingOrigin) =>
            localNetworkPermitted(pages, contents, requestingOrigin, embeddingOrigin),
        },
        noteExclusiveAccessGrant,
      );
      installLocalNetworkAccess(pages);
      handleDownloads(pages);
    };
    setUpBrowserSession(browserSession);
    installIncognitoSessions(setUpBrowserSession);
    installBrowserFavicons((incognito) => (incognito ? currentIncognitoSession() : browserSession));
    installClientCertificatePicker(
      (pages) => pages === browserSession || isIncognitoSession(pages),
    );
    // Not for incognito sessions, whose pages get no notifications.
    installServiceWorkerNotifications(browserSession);

    buildAppMenu();
    applyLaunchSettings(await readLaunchSettings());
    // Before any page loads: every request the windows make to the server carries the secret.
    authorizeWindowRequests(session.defaultSession, APP_ORIGIN);
    await createWindow();
    const opensAtLaunch = launchOpens;
    launchOpens = null;
    for (const open of opensAtLaunch ?? []) openFromOS(open);
    if (launchLink) showInLastUsedWindow(launchLink.link);
    startMainProcessMonitor();
    if (!IS_DEMO) scheduleAutomaticUpdateCheck();

    // On macOS, clicking the dock icon after all windows are closed re-activates.
    app.on("activate", () => {
      ensureWindow().catch(showStartupError);
    });
  } catch (err) {
    showStartupError(err);
    stopServer("end");
    quitApp(QUIT);
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    // No window is left to ask in: the setting decides, as at logout.
    const plan = unplannedQuit(whenQuitting, false);
    if (plan !== ASK) quitApp(plan);
  }
});

/** How long quitting waits for the windows' layout promotes to reach the server. */
const QUIT_PROMOTE_WAIT_MS = 2000;
let promotesSettledForQuit = false;

app.on("before-quit", (event) => {
  if (quitPlans.begin(unplannedQuitPlan()) !== ASK) {
    // Decided another way (Quit and Keep Terminals while asked): the question is moot.
    quitQuestion?.abort();
    quitQuestion = null;
    quitClosingWindows = true;
    return;
  }
  event.preventDefault();
  askThenQuit();
});

// The server lives as long as the app. Windows are closed by now, and the ones the quit closed were
// promoted in one request as the last of them closed, the one used last at the end
// (`LayoutWindows`); any still held go now. Quitting waits for the promotes before stopping the server, which then finishes the API requests it has received
// before exiting. Not while Squirrel quits to install an update: a promote that did not land is
// recovered when the next server starts.
app.on("will-quit", (event) => {
  promoteLayouts(layoutWindows.takeHeld());
  const installing = isInstallingUpdate();
  if (promotesSettledForQuit || pendingPromotes.size === 0 || installing) {
    const plan = planAtWillQuit(
      quitPlans.current(),
      installing ? terminalsForUpdateInstall() : null,
    );
    // Here rather than before `app.quit()`: a relaunch is armed only for a quit that happens.
    if (plan.relaunch) app.relaunch();
    stopServer(plan.terminals);
    return;
  }
  event.preventDefault();
  promotesSettledForQuit = true;
  const plan = quitPlans.current();
  void Promise.race([Promise.allSettled(pendingPromotes), sleep(QUIT_PROMOTE_WAIT_MS)]).then(() =>
    quitApp(plan),
  );
});
