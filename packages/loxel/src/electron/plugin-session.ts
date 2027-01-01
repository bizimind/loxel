/**
 * A plugin's browser session: nothing but its own files loads in it, and nothing leaves it. Each
 * plugin has its own, which is also how main knows which plugin a page belongs to. What each rule
 * here stops is listed in docs/PLUGINS.md, and plugin-isolation.test.ts checks them in Electron.
 */
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";

import { type Session, type WebContents, type WebPreferences, protocol, session } from "electron";

import type { RunningPlugin } from "./plugin-registry";

export const PLUGIN_SCHEME = "loxel-plugin";

/** The start of every URL of a plugin's files. */
export function pluginOrigin(id: string): string {
  return `${PLUGIN_SCHEME}://${id}`;
}

/** Call before the app is ready. */
export function registerPluginScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: PLUGIN_SCHEME,
      // `corsEnabled`: a sandboxed page has no origin, so its modules load as cross-origin ones.
      privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
    },
  ]);
}

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

function responseHeaders(id: string, file: string): Record<string, string> {
  const own = pluginOrigin(id);
  return {
    "content-type": CONTENT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
    "content-security-policy": [
      // No origin: the page can't reach into a blank frame, whose WebRTC the preload hasn't removed.
      "sandbox allow-scripts allow-forms",
      "default-src 'none'",
      `script-src ${own}`,
      `style-src ${own} 'unsafe-inline'`,
      `img-src ${own} data:`,
      `font-src ${own} data:`,
      `connect-src ${own}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
    // The page has no origin, so this is how it reads its own files. Only its session serves them.
    "access-control-allow-origin": "*",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
  };
}

/** The real path of `urlPath` in `root`, or null when it is not a file in it, links followed. */
async function pluginFile(root: string, urlPath: string): Promise<string | null> {
  try {
    const file = await realpath(path.join(root, decodeURIComponent(urlPath)));
    return file.startsWith(root + path.sep) ? file : null;
  } catch {
    return null;
  }
}

const pluginOfSession = new WeakMap<Session, string>();
const sessions = new Map<string, Session>();

/** The plugin a page belongs to, by its session; null for a page that is no plugin's. */
export function pluginOfContents(contents: WebContents): string | null {
  return pluginOfSession.get(contents.session) ?? null;
}

/** In memory: a plugin's page keeps nothing itself, only through the SDK's storage. */
function pluginPartition(id: string): string {
  return `plugin-${id}`;
}

function setUpSession(id: string, running: (id: string) => RunningPlugin | null): void {
  if (sessions.has(id)) return;
  const pages = session.fromPartition(pluginPartition(id));
  sessions.set(id, pages);
  pluginOfSession.set(pages, id);

  pages.protocol.handle(PLUGIN_SCHEME, async (request) => {
    const notFound = new Response("Not found", { status: 404 });
    const url = new URL(request.url);
    const plugin = running(id);
    if (!plugin || url.host !== id || request.method !== "GET") return notFound;
    const file = await pluginFile(plugin.root, url.pathname);
    if (!file) return notFound;
    try {
      const body = new Uint8Array(await readFile(file));
      return new Response(body, { headers: responseHeaders(id, file) });
    } catch {
      return notFound;
    }
  });
  pages.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !details.url.startsWith(`${pluginOrigin(id)}/`) });
  });
  pages.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  pages.setPermissionCheckHandler(() => false);
  pages.setDevicePermissionHandler(() => false);
  pages.on("will-download", (event) => event.preventDefault());
  // Spell checking downloads dictionaries on some systems.
  pages.setSpellCheckerEnabled(false);
}

/**
 * Prepare an attaching `<webview>` for a page of plugin `id`, whatever its element asks for. Returns
 * whether it may attach: only on one of that plugin's own files.
 */
export function securePluginAttach(
  webPreferences: WebPreferences,
  src: string | undefined,
  id: string,
  running: (id: string) => RunningPlugin | null,
): boolean {
  if (!src?.startsWith(`${pluginOrigin(id)}/`) || !running(id)) return false;
  setUpSession(id, running);
  for (const key of Object.keys(webPreferences)) {
    Reflect.deleteProperty(webPreferences, key);
  }
  Object.assign(webPreferences, {
    partition: pluginPartition(id),
    preload: path.join(import.meta.dirname, "plugin-preload.cjs"),
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    // Sandboxed, so this only runs the preload in frames, to remove WebRTC there too.
    nodeIntegrationInSubFrames: true,
    webSecurity: true,
    webviewTag: false,
    plugins: false,
    navigateOnDragDrop: false,
    disableDialogs: true,
    // `<link rel="dns-prefetch">` looks a name up past the request filter and the page's policy.
    additionalArguments: ["--blink-settings=dnsPrefetchingEnabled=false"],
  } satisfies WebPreferences);
  return true;
}

/** Keep a plugin's page on its own files. Call when its webContents is created. */
export function confinePluginPage(contents: WebContents, id: string): void {
  // Besides the preload removing WebRTC, which this keeps from sending anything but through a proxy.
  contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
  contents.on("will-frame-navigate", (event) => {
    if (!event.url.startsWith(`${pluginOrigin(id)}/`)) event.preventDefault();
  });
}
