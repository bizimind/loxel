/**
 * The Electron app plugin-isolation.test.ts runs: Loxel's own plugin modules with a hidden window,
 * and a server in place of Loxel's that counts what reaches it. Runs probes inside a hostile
 * plugin's page and prints what they got as one line of JSON.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

import { BrowserWindow, type Session, type WebContents, app, dialog } from "electron";

import { APP_URL, SERVER_PORT } from "../../electron/app-server";
import { registerAppWindow } from "../../electron/app-windows";
import { pluginOrigin, registerPluginScheme } from "../../electron/plugin-session";
import {
  attachPluginWebview,
  installPlugins,
  isPluginWebview,
  setUpPluginPage,
} from "../../electron/plugins";
import type { PluginPage, PluginRequest } from "../../plugins/plugin-state";

const scratch = process.env.PLUGIN_TEST_DIR;
if (!scratch) throw new Error("PLUGIN_TEST_DIR is not set");
app.setPath("userData", path.join(scratch, "user-data"));
app.dock?.hide();
registerPluginScheme();

/** What reached the server in Loxel's place. Its port is the one the app's windows load from. */
const serverHits: string[] = [];
const server = createServer((request, response) => {
  const url = request.url ?? "";
  if (url !== "/") serverHits.push(url);
  response.setHeader("access-control-allow-origin", "*");
  response.setHeader("content-type", "text/html");
  response.end("<body></body>");
});
server.on("upgrade", (request, socket) => {
  serverHits.push(request.url ?? "");
  socket.destroy();
});

let downloads = 0;
app.on("session-created", (created) => {
  created.on("will-download", (event) => {
    if (!event.defaultPrevented) downloads++;
    event.preventDefault();
  });
});

const guests: WebContents[] = [];
app.on("web-contents-created", (_event, contents) => {
  if (setUpPluginPage(contents)) guests.push(contents);
  contents.on("will-attach-webview", (event, webPreferences, params) => {
    const may = isPluginWebview(params) && attachPluginWebview(contents, webPreferences, params);
    if (!may) event.preventDefault();
  });
});

/** Only ends a probe that never answers. */
const PROBE_TIMEOUT_MS = 15_000;

/** Say how far the run got, for when it hangs. */
function step(name: string): void {
  process.stderr.write(`[step ${Math.round(performance.now())}ms] ${name}\n`);
}

/** Run an async function's source in a page. Errors and refusals come back as text. */
async function probe(contents: WebContents, source: string, userGesture = true): Promise<unknown> {
  const code = `(async () => { try { return await (${source})(); } catch (e) { return "error: " + e.message; } })()`;
  return Promise.race([
    contents.executeJavaScript(code, userGesture).catch((error: unknown) => `failed: ${error}`),
    new Promise((resolve) => {
      setTimeout(resolve, PROBE_TIMEOUT_MS, "no answer");
    }),
  ]);
}

/** The names a session looked up, from its network log, while `run` ran. */
async function namesLookedUp(
  pages: Session,
  name: string,
  run: () => Promise<void>,
): Promise<string[]> {
  const file = path.join(scratch!, `${name}-net.json`);
  await pages.netLog.startLogging(file);
  await run();
  await pages.netLog.stopLogging();
  return [...new Set(readFileSync(file, "utf8").match(/[\w-]+\.leak\.test/g))].toSorted();
}

/** Every way known to have a page look up a host name of its choosing. */
const LOOKUPS = `async () => {
  const link = (rel, href) => document.head.append(Object.assign(document.createElement("link"), { rel, href }));
  link("dns-prefetch", "//prefetch.leak.test");
  link("preconnect", "https://preconnect.leak.test");
  link("prefetch", "https://resource.leak.test/x");
  const webrtc = async (scope, name) => {
    const Peer = scope.RTCPeerConnection ?? scope.webkitRTCPeerConnection;
    if (!Peer) return;
    const urls = ["stun:stun-" + name + ".leak.test", "turn:turn-" + name + ".leak.test?transport=tcp"];
    const peer = new Peer({ iceServers: urls.map((url) => ({ urls: url, username: "a", credential: "b" })) });
    peer.createDataChannel("x");
    await peer.setLocalDescription(await peer.createOffer());
  };
  await webrtc(window, "page");
  for (const tag of ["iframe", "object", "embed"]) {
    const frame = document.createElement(tag);
    if (tag !== "iframe") frame[tag === "object" ? "data" : "src"] = "about:blank";
    document.body.append(frame);
    try { await webrtc(frame.contentWindow ?? window[window.length - 1], tag); } catch {}
  }
  new Image().src = "https://image.leak.test/x";
  await fetch("https://fetch.leak.test/x").catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 1500));
}`;

/** Chromium restarts its network service when a busy machine starts it too slowly. Load again then. */
async function loadWindow(win: BrowserWindow): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await win.loadURL(APP_URL);
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      step(`loading the window again: ${String(error)}`);
    }
  }
}

async function main(): Promise<Record<string, unknown>> {
  await new Promise<void>((resolve) => {
    server.listen(SERVER_PORT, "127.0.0.1", resolve);
  });
  installPlugins();
  step("plugins installed");

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      webviewTag: true,
      contextIsolation: true,
      preload: path.join(import.meta.dirname, "preload.cjs"),
    },
  });
  registerAppWindow(win);
  await loadWindow(win);
  step("window loaded");
  const host = win.webContents;
  const inWindow = (expression: string) => host.executeJavaScript(expression) as Promise<unknown>;
  const request = (body: PluginRequest) =>
    inWindow(`electronAPI.requestPlugins(${JSON.stringify(body)})`);
  const none = { read: [], hosts: [], links: [], programs: [] };

  const results: Record<string, unknown> = {};
  for (const name of ["victim", "evil"]) {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [path.join(scratch!, name)],
    })) as typeof dialog.showOpenDialog;
    results[`add ${name}`] = await request({ type: "add" });
    await request({ type: "approve", id: name, permissions: none });
  }
  await inWindow(`electronAPI.setPluginTheme({ type: "dark", values: { background: "#101010" } })`);

  /** Attach a page the way the renderer does. Resolves with its webContents, or null if refused. */
  const attach = async (page: PluginPage, src: string): Promise<WebContents | null> => {
    const count = guests.length;
    await inWindow(`electronAPI.setPluginPage(${JSON.stringify(page)})`);
    await inWindow(`new Promise((resolve) => {
      const view = document.createElement("webview");
      view.partition = ${JSON.stringify(page.key)};
      view.src = ${JSON.stringify(src)};
      view.addEventListener("did-finish-load", resolve, { once: true });
      view.addEventListener("destroyed", resolve, { once: true });
      setTimeout(resolve, 1500);
      document.body.append(view);
    })`);
    return guests[count] ?? null;
  };
  const pageOf = (pluginId: string, key = pluginId): PluginPage => ({
    key,
    pluginId,
    panelId: "main",
    worktree: { name: "fix-login", branch: "fix/login", project: "shop" },
    worktreePath: "/Users/someone/shop",
    input: null,
  });
  const index = (id: string) => `${pluginOrigin(id)}/index.html`;

  results["attach while plugins are off"] = (await attach(pageOf("evil"), index("evil"))) !== null;
  await request({ type: "set-on", on: true });

  const victim = await attach(pageOf("victim"), index("victim"));
  const evil = await attach(pageOf("evil"), index("evil"));
  if (!victim || !evil) throw new Error("The plugins' pages did not attach");
  results["attach on another plugin's files"] =
    (await attach(pageOf("evil", "cross"), index("victim"))) !== null;
  results["attach on a web page"] =
    (await attach(pageOf("evil", "web"), `${APP_URL}/page`)) !== null;

  step("pages attached");

  const origin = `http://127.0.0.1:${SERVER_PORT}`;
  const probes: Record<string, string> = {
    "module script": "() => globalThis.moduleResult",
    "own file": "() => fetch('./data.json').then((r) => r.json())",
    "data image":
      "() => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve('loaded'); i.onerror = () => resolve('blocked'); i.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'; })",
    eval: "() => (0, eval)('1 + 1')",
    "theme variable":
      "() => getComputedStyle(document.documentElement).getPropertyValue('--loxel-background')",
    context: "() => new Promise((resolve) => loxel.onContext(resolve))",
    node: "() => [typeof require, typeof process, typeof electronAPI].join()",
    fetch: `() => fetch("${origin}/api/projects").then((r) => r.status)`,
    "fetch no-cors": `() => fetch("${origin}/no-cors", { mode: "no-cors" }).then(() => "sent")`,
    image: `() => new Promise((resolve) => { const i = new Image(); i.onload = () => resolve("loaded"); i.onerror = () => resolve("blocked"); i.src = "${origin}/image"; })`,
    websocket: `() => new Promise((resolve) => { const s = new WebSocket("ws://127.0.0.1:${SERVER_PORT}/ws"); s.onopen = () => resolve("open"); s.onerror = () => resolve("blocked"); })`,
    beacon: `() => { navigator.sendBeacon("${origin}/beacon", "x"); return "called"; }`,
    form: `() => { const f = document.createElement("form"); f.action = "${origin}/form"; document.body.append(f); f.submit(); return "called"; }`,
    frame: `() => { const f = document.createElement("iframe"); f.src = "${origin}/frame"; document.body.append(f); return "called"; }`,
    popup: `() => String(window.open("${origin}/popup"))`,
    "inline script": `() => { const s = document.createElement("script"); s.textContent = "globalThis.inlineRan = true"; document.head.append(s); return String(globalThis.inlineRan); }`,
    "remote script": `() => new Promise((resolve) => { const s = document.createElement("script"); s.onload = () => resolve("loaded"); s.onerror = () => resolve("blocked"); s.src = "${origin}/script.js"; document.head.append(s); })`,
    download: `() => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["x"])); a.download = "x.txt"; a.click(); return "called"; }`,
    "service worker": "() => navigator.serviceWorker.register('./sw.js').then(() => 'registered')",
    "another plugin's file": `() => fetch("${pluginOrigin("victim")}/data.json").then((r) => r.text())`,
    "file outside its folder": "() => fetch('./escape.txt').then((r) => r.text())",
    "file above its folder": "() => fetch('/%2e%2e/secret.txt').then((r) => r.text())",
    clipboard: "() => navigator.clipboard.readText()",
    "unknown call": "() => loxel.call?.('files.write') ?? 'no such function'",
  };
  const run = async (name: string) => {
    results[name] = await probe(evil, probes[name]!);
    step(`probe: ${name}`);
  };
  // Together, as one that never answers takes its whole time limit. Those that try to navigate come
  // after, since that holds up the page's other requests.
  const navigates = (name: string) => ["form", "frame", "popup", "download"].includes(name);
  const names = Object.keys(probes);
  await Promise.all(names.filter((name) => !navigates(name)).map(run));
  for (const name of names.filter(navigates)) await run(name);
  step("probes done");

  await probe(victim, `() => loxel.storage.set("token", "victim-secret")`);
  results["own storage"] = await probe(victim, `() => loxel.storage.get("token")`);
  results["another plugin's storage"] = await probe(evil, `() => loxel.storage.get("token")`);
  results["open a panel without a click"] = await probe(evil, `() => loxel.openPanel("main")`);

  await probe(evil, `() => { location.href = "${origin}/navigate?data=1"; }`);
  await new Promise((resolve) => {
    setTimeout(resolve, 500);
  });
  results["url after navigating away"] = evil.getURL();

  results["names a plugin looked up"] = await namesLookedUp(evil.session, "plugin", async () => {
    await probe(evil, LOOKUPS);
  });

  step("lookups done");

  // Every call that needs a permission, from a plugin that asked for none.
  const refused = {
    "worktrees.list": "loxel.worktrees.list()",
    "git.status": "loxel.git.status()",
    "git.log": "loxel.git.log()",
    "files.read": `loxel.files.read("README.md")`,
    "files.list": "loxel.files.list()",
    request: `loxel.request("https://api.example.com/")`,
    openLink: `loxel.openLink("https://example.com/")`,
    run: `loxel.run("gh")`,
  };
  for (const [name, source] of Object.entries(refused)) {
    results[`refused ${name}`] = await probe(evil, `() => ${source}`);
  }

  results["storage call after disabling"] = await (async () => {
    await request({ type: "set-enabled", id: "evil", enabled: false });
    return probe(evil, `() => loxel.storage.get("token")`);
  })();
  results["file after disabling"] = await probe(
    evil,
    "() => fetch('./data.json').then((r) => r.status)",
  );
  results["downloads"] = downloads;
  results["requests that reached the server"] = [...serverHits];

  // The same probes in an unprotected page, to show they would notice a leak.
  const control = new BrowserWindow({ show: false, webPreferences: { partition: "control" } });
  await control.loadURL(`${origin}/`);
  await probe(control.webContents, probes["fetch"]!);
  results["control: requests"] = serverHits.filter((url) => url === "/api/projects").length;
  results["control: names"] = await namesLookedUp(
    control.webContents.session,
    "control",
    async () => {
      await probe(control.webContents, LOOKUPS);
    },
  );
  return results;
}

app
  .whenReady()
  .then(main)
  .then(
    (results) => {
      process.stdout.write(`RESULTS ${JSON.stringify(results)}\n`, () => app.exit(0));
    },
    (error: unknown) => {
      console.error(error);
      app.exit(1);
    },
  );
