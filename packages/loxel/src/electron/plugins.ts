/**
 * Plugins in Electron main: what Loxel's windows can ask about them, attaching their pages, and
 * passing on the pages' SDK calls. See docs/PLUGINS.md.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  type WebContents,
  type WebPreferences,
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
} from "electron";
import { z } from "zod";

import packageJson from "../../package.json";
import type { PluginDataRequest } from "../api/plugin-data-model";
import { PluginError, pluginErrorMessage } from "../plugins/plugin-error";
import {
  type PluginPage,
  PluginPageSchema,
  PluginRequestSchema,
  type PluginRequest,
  type PluginRequestResult,
  type PluginTheme,
  PluginThemeSchema,
} from "../plugins/plugin-state";
import { serverFetch } from "./app-server";
import { appWindowList, handleAppWindowInvoke, onAppWindowMessage } from "./app-windows";
import { IS_DEMO } from "./env";
import {
  PLUGINS_CHANGED,
  PLUGINS_GET,
  PLUGINS_REQUEST,
  PLUGIN_CALL,
  PLUGIN_CONTEXT,
  PLUGIN_OPEN,
  PLUGIN_PAGE,
  PLUGIN_START,
  PLUGIN_THEME,
} from "./ipc-channels";
import { callPlugin } from "./plugin-calls";
import { PluginRegistry, type PluginStateFile } from "./plugin-registry";
import {
  PLUGIN_SCHEME,
  confinePluginPage,
  pluginOfContents,
  securePluginAttach,
} from "./plugin-session";
import { PluginStorage } from "./plugin-storage";
import { trackUserActivation } from "./user-activation";
import { forwardWebviewKeystrokes } from "./webview-keystrokes";

/** The most calls one page can have running, so a runaway plugin can't pile them up. */
const MAX_RUNNING_CALLS = 16;

interface HostedPage {
  host: WebContents;
  page: PluginPage;
  runningCalls: number;
}

/** The pages each window said it is about to show, or shows, by the window's key for them. */
const pagesByHost = new WeakMap<WebContents, Map<string, PluginPage>>();
const hostedPages = new WeakMap<WebContents, HostedPage>();
const themeByHost = new WeakMap<WebContents, PluginTheme>();

/** The page of the webview attaching now. Electron creates its webContents in the same task. */
let attaching: { host: WebContents; page: PluginPage } | null = null;

let registry: PluginRegistry;
let storage: PluginStorage;

/**
 * The state file, encrypted so that a program running in a terminal can't add or turn on a plugin.
 * Without encryption plugins last until Loxel quits. A demo keeps it plain, to not ask for the
 * keychain.
 */
function stateFile(): PluginStateFile {
  const file = path.join(app.getPath("userData"), IS_DEMO ? "plugins.json" : "plugins.bin");
  return {
    read: () => {
      if (!existsSync(file)) return null;
      const saved = readFileSync(file);
      return IS_DEMO ? saved.toString() : safeStorage.decryptString(saved);
    },
    write: (text) => {
      if (!IS_DEMO && !safeStorage.isEncryptionAvailable()) return;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(`${file}.tmp`, IS_DEMO ? text : safeStorage.encryptString(text), {
        mode: 0o600,
      });
      renameSync(`${file}.tmp`, file);
    },
  };
}

/** Call once the app is ready, before its first window. */
export function installPlugins(): void {
  storage = new PluginStorage(path.join(app.getPath("userData"), "plugin-storage"));
  registry = new PluginRegistry({
    file: stateFile(),
    loxelVersion: packageJson.version,
    onChange: () => {
      for (const win of appWindowList()) win.webContents.send(PLUGINS_CHANGED, registry.state);
    },
  });

  handleAppWindowInvoke(PLUGINS_GET, () => registry.state);
  handleAppWindowInvoke(PLUGINS_REQUEST, async (event, raw): Promise<PluginRequestResult> => {
    try {
      const request = PluginRequestSchema.parse(raw);
      return { ok: true, added: await handleRequest(request, event.sender) };
    } catch (error) {
      return { ok: false, error: errorMessage(error) };
    }
  });
  onAppWindowMessage(PLUGIN_PAGE, (event, raw) => setPage(event.sender, raw));
  onAppWindowMessage(PLUGIN_THEME, (event, raw) => {
    const theme = PluginThemeSchema.safeParse(raw);
    if (!theme.success) return;
    themeByHost.set(event.sender, theme.data);
    for (const guest of guestsOf(event.sender)) sendContext(guest);
  });

  ipcMain.on(PLUGIN_START, (event) => {
    event.returnValue = contextOf(event.sender);
  });
  ipcMain.handle(PLUGIN_CALL, async (event, method: unknown, args: unknown) => {
    try {
      if (event.senderFrame !== event.sender.mainFrame)
        throw new PluginError("Not the plugin's page");
      return { ok: true, value: await handleCall(event.sender, method, args) };
    } catch (error) {
      if (!(error instanceof PluginError)) console.warn("[plugins] A plugin's call failed:", error);
      return { ok: false, error: pluginErrorMessage(error) };
    }
  });
}

/** Returns the id of the plugin an `add` added. */
async function handleRequest(
  request: PluginRequest,
  sender: WebContents,
): Promise<string | undefined> {
  switch (request.type) {
    case "set-on":
      registry.setOn(request.on);
      return undefined;
    case "add": {
      const win = BrowserWindow.fromWebContents(sender);
      const options = { properties: ["openDirectory" as const], buttonLabel: "Add Plugin" };
      const { filePaths } = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      const [folder] = filePaths;
      return folder === undefined ? undefined : registry.add(folder);
    }
    case "remove":
      registry.remove(request.id);
      await storage.clear(request.id);
      return undefined;
    case "set-enabled":
      registry.setEnabled(request.id, request.enabled);
      return undefined;
    case "reload":
      registry.reload(request.id);
      return undefined;
    case "approve":
      registry.approve(request.id, request.permissions);
      return undefined;
    case "revoke":
      registry.revoke(request.id);
      return undefined;
    default: {
      const exhaustive: never = request;
      throw new Error(`Unknown request: ${String(exhaustive)}`);
    }
  }
}

function setPage(host: WebContents, raw: unknown): void {
  const parsed = PluginPageSchema.safeParse(raw);
  if (!parsed.success) return;
  const page = parsed.data;
  const pages = pagesByHost.get(host) ?? new Map<string, PluginPage>();
  pagesByHost.set(host, pages.set(page.key, page));
  for (const guest of guestsOf(host)) {
    const hosted = hostedPages.get(guest);
    if (hosted?.page.key !== page.key || hosted.page.pluginId !== page.pluginId) continue;
    hosted.page = page;
    sendContext(guest);
  }
}

/** The plugin pages a window shows now. */
const guests = new Set<WebContents>();
function guestsOf(host: WebContents): WebContents[] {
  return [...guests].filter((guest) => hostedPages.get(guest)?.host === host);
}

/** What the page's SDK gives the plugin, or null for a page main doesn't know. */
function contextOf(guest: WebContents) {
  const hosted = hostedPages.get(guest);
  const theme = hosted && themeByHost.get(hosted.host);
  if (!hosted || !theme) return null;
  const { worktree, input } = hosted.page;
  return { worktree, input: input ?? null, theme };
}

function sendContext(guest: WebContents): void {
  const context = contextOf(guest);
  if (context && !guest.isDestroyed()) guest.send(PLUGIN_CONTEXT, context);
}

const DataAnswerSchema = z.union([
  z.object({ error: z.string() }),
  z.object({ value: z.unknown() }),
]);

/** Ask the server for something a plugin may read. */
async function readData(request: PluginDataRequest): Promise<unknown> {
  const response = await serverFetch("/api/plugin-data", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const answer = DataAnswerSchema.parse(await response.json());
  if ("error" in answer) throw new PluginError(answer.error);
  return answer.value;
}

async function handleCall(guest: WebContents, method: unknown, args: unknown): Promise<unknown> {
  const id = pluginOfContents(guest);
  const hosted = hostedPages.get(guest);
  const plugin = id === null ? null : registry.running(id);
  if (id === null || !hosted || !plugin) throw new PluginError("The plugin is not running");
  if (hosted.runningCalls >= MAX_RUNNING_CALLS) throw new PluginError("Too many calls at once");
  const activation = trackUserActivation(guest);
  hosted.runningCalls++;
  try {
    return await callPlugin(method, args, {
      id,
      plugin,
      page: hosted.page,
      storage,
      consumeActivation: () => {
        const isActive = activation.isActive();
        if (isActive) activation.consume();
        return isActive;
      },
      open: (request) => {
        if (!hosted.host.isDestroyed()) hosted.host.send(PLUGIN_OPEN, request);
      },
      readData,
    });
  } finally {
    hosted.runningCalls--;
  }
}

/** Whether a `<webview>` asks for a plugin's page, rather than a browser panel's. */
export function isPluginWebview(params: Record<string, string | undefined>): boolean {
  return params.src?.startsWith(`${PLUGIN_SCHEME}:`) ?? false;
}

/**
 * Prepare an attaching plugin webview. Its `partition` names one of the pages its window reported.
 * Returns whether it may attach.
 */
export function attachPluginWebview(
  host: WebContents,
  webPreferences: WebPreferences,
  params: Record<string, string | undefined>,
): boolean {
  const page = pagesByHost.get(host)?.get(params.partition ?? "");
  if (!page) return false;
  registry.refresh(page.pluginId);
  const running = (id: string) => registry.running(id);
  if (!securePluginAttach(webPreferences, params.src, page.pluginId, running)) return false;
  attaching = { host, page };
  return true;
}

/** Set up `contents` if it is a plugin's page, when it is created. Returns whether it is. */
export function setUpPluginPage(contents: WebContents): boolean {
  const id = pluginOfContents(contents);
  if (id === null) return false;
  confinePluginPage(contents, id);
  trackUserActivation(contents);
  forwardWebviewKeystrokes(contents);
  if (attaching && attaching.page.pluginId === id) {
    hostedPages.set(contents, { ...attaching, runningCalls: 0 });
    guests.add(contents);
    contents.once("destroyed", () => guests.delete(contents));
  }
  attaching = null;
  return true;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
