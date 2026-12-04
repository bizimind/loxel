/**
 * Browser control: a terminal, with the user's approval, controls browser panel tabs through a
 * standard CDP endpoint (`browser-control-endpoint.ts`). A grant is a secret token, a set of tabs
 * and a set of approved sites, and belongs to the terminal that asked. This module asks the user
 * (a bar in the tab, through the shared permission prompts), keeps the grants, pauses a tab that
 * navigates to a site its grant doesn't cover, joins tabs a controlled page or its client opens,
 * tells the window what each tab's indicator shows, and keeps the sites the user always allows,
 * encrypted with `safeStorage`. See docs/BROWSER_CONTROL_SPEC.md.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { type IpcMainEvent, type WebContents, app, safeStorage, session } from "electron";

import { BROWSER_CONTROL_ANSWER_MS, type BrowserControlResult } from "../api/browser-control-model";
import { onAppWindowMessage, handleAppWindowInvoke } from "./app-windows";
import { type ControlEndpoint, startControlEndpoint } from "./browser-control-endpoint";
import {
  type BrowserControlPrompt,
  type BrowserControlPromptAnswer,
  type BrowserControlState,
  type BrowserControlTerminal,
  browserControlAskSchema,
  browserControlRespondSchema,
  browserControlTabOpenedSchema,
} from "./browser-control-protocol";
import { ControlConnection, type ControlTab } from "./browser-control-session";
import { BROWSER_PARTITION, isIncognitoSession } from "./browser-partition";
import { siteLabel, siteOf } from "./browser-site";
import { dispatchingControlInput } from "./control-input";
import {
  acquireDebugger,
  detachingDebugger,
  holdsDebugger,
  releaseDebugger,
  resetDebugger,
} from "./guest-debugger";
import { hostedWebview } from "./hosted-webview";
import {
  BROWSER_CONTROL_ASK,
  BROWSER_CONTROL_CLOSE_TAB,
  BROWSER_CONTROL_DISMISS_NOTICE,
  BROWSER_CONTROL_LISTEN,
  BROWSER_CONTROL_OPEN_TAB,
  BROWSER_CONTROL_PROMPT,
  BROWSER_CONTROL_RESPOND,
  BROWSER_CONTROL_SITE_REVOKE,
  BROWSER_CONTROL_SITES_GET,
  BROWSER_CONTROL_STATE,
  BROWSER_CONTROL_STOP,
  BROWSER_CONTROL_TAB_OPENED,
  BROWSER_CONTROL_TERMINAL_ENDED,
  BROWSER_CONTROL_WITHDRAWN,
} from "./ipc-channels";
import { createListeningRenderers } from "./listening-renderers";
import { type PanelPrompt, createPermissionPrompts } from "./permission-prompts";

/** A grant with no client connected for this long ends. */
const IDLE_MS = 10 * 60_000;
/** A client-opened tab on another site is closed if the user doesn't answer within this. */
const CLIENT_TAB_ANSWER_MS = 2 * 60_000;
/** How long a tab may take to commit its first web page before the request fails. */
const FIRST_PAGE_MS = 30_000;

type Params = Record<string, unknown>;

interface Tab extends ControlTab {
  guest: WebContents;
  host: WebContents;
  paused: boolean;
  /** Undo this tab's listeners when it leaves the grant. */
  release: () => void;
}

interface Grant {
  token: string;
  browserId: string;
  terminal: BrowserControlTerminal;
  sites: Set<string>;
  tabs: Map<number, Tab>;
  connection: ControlConnection | null;
  closeClient: (() => void) | null;
  refusedConnection: boolean;
  idle: ReturnType<typeof setTimeout> | null;
}

interface ControlPrompt extends PanelPrompt {
  kind: BrowserControlPrompt["kind"];
  terminalLabel: string;
  canAlwaysAllow: boolean;
  answer: (answer: BrowserControlPromptAnswer) => void;
}

const grants = new Map<string, Grant>();
/** Each controlled guest's grant. */
const grantOfGuest = new Map<number, Grant>();
const listening = createListeningRenderers();
let endpoint: Promise<ControlEndpoint> | null = null;

const prompts = createPermissionPrompts<ControlPrompt>(
  { request: BROWSER_CONTROL_PROMPT, withdrawn: BROWSER_CONTROL_WITHDRAWN },
  (id, prompt): BrowserControlPrompt => ({
    id,
    webContentsId: prompt.guestId,
    kind: prompt.kind,
    terminalLabel: prompt.terminalLabel,
    siteLabel: siteLabel(prompt.origin),
    canAlwaysAllow: prompt.canAlwaysAllow,
  }),
);

// --- Always allow, encrypted on disk ---

let alwaysSites: Set<string> | null = null;

const sitesFile = () => path.join(app.getPath("userData"), "browser-control-sites.bin");

function savedSites(): Set<string> {
  if (alwaysSites) return alwaysSites;
  alwaysSites = new Set();
  try {
    if (existsSync(sitesFile()) && safeStorage.isEncryptionAvailable()) {
      const parsed: unknown = JSON.parse(safeStorage.decryptString(readFileSync(sitesFile())));
      if (Array.isArray(parsed)) {
        for (const site of parsed)
          if (typeof site === "string" && siteOf(site) === site) alwaysSites.add(site);
      }
    }
  } catch (error) {
    console.warn("[browser-control] Could not read the always-allowed sites:", error);
  }
  return alwaysSites;
}

function saveSites(): void {
  // Without encryption, decisions that skip the approval bar stay in memory only.
  if (!safeStorage.isEncryptionAvailable()) return;
  try {
    mkdirSync(path.dirname(sitesFile()), { recursive: true });
    writeFileSync(sitesFile(), safeStorage.encryptString(JSON.stringify([...savedSites()])), {
      mode: 0o600,
    });
  } catch (error) {
    console.warn("[browser-control] Could not save the always-allowed sites:", error);
  }
}

// --- Indicator ---

function sendState(tab: Tab, grant: Grant | null): void {
  if (tab.host.isDestroyed() || !listening.has(tab.host.id)) return;
  const state: BrowserControlState = {
    webContentsId: tab.guest.id,
    control: grant && {
      terminalLabel: grant.terminal.label,
      paused: tab.paused,
      clientConnected: grant.connection !== null,
      refusedConnection: grant.refusedConnection,
    },
  };
  tab.host.send(BROWSER_CONTROL_STATE, state);
}

const sendGrantState = (grant: Grant) => {
  for (const tab of grant.tabs.values()) sendState(tab, grant);
};

// --- Asking ---

/**
 * Show a prompt in the tab's panel and wait for the answer; `deny` when withdrawn (the page left,
 * the tab closed) or after `timeoutMs`.
 */
function ask(
  guest: WebContents,
  host: WebContents,
  site: string,
  fields: Pick<ControlPrompt, "kind" | "terminalLabel">,
  timeoutMs: number | null,
): Promise<BrowserControlPromptAnswer | "timeout"> {
  return new Promise((resolve) => {
    let settled = false;
    let id = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const settle = (answer: BrowserControlPromptAnswer | "timeout") => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      guest.off("did-start-navigation", onNavigation);
      guest.off("destroyed", onGone);
      prompts.withdraw(id);
      resolve(answer);
    };
    const onNavigation = (details: {
      isMainFrame: boolean;
      isSameDocument: boolean;
      url: string;
    }) => {
      if (details.isMainFrame && !details.isSameDocument && siteOf(details.url) !== site)
        settle("deny");
    };
    const onGone = () => settle("deny");
    guest.on("did-start-navigation", onNavigation);
    guest.once("destroyed", onGone);
    if (timeoutMs !== null) timer = setTimeout(() => settle("timeout"), timeoutMs);
    id = prompts.show({
      guestId: guest.id,
      host,
      origin: site,
      ...fields,
      canAlwaysAllow: !isIncognitoSession(guest.session),
      answer: settle,
    });
  });
}

/** The site of the guest's page, waiting for its first web page if it has none yet. */
function pageSite(guest: WebContents): Promise<string | null> {
  const now = siteOf(guest.getURL());
  if (now) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (site: string | null) => {
      clearTimeout(timer);
      guest.off("did-navigate", onNavigate);
      guest.off("destroyed", onGone);
      resolve(site);
    };
    const onNavigate = (_event: unknown, url: string) => {
      const site = siteOf(url);
      if (site) done(site);
    };
    const onGone = () => done(null);
    const timer = setTimeout(() => done(null), FIRST_PAGE_MS);
    guest.on("did-navigate", onNavigate);
    guest.once("destroyed", onGone);
  });
}

const refused = (
  reason: "denied" | "timeout" | "held" | "failed",
  message: string,
): BrowserControlResult => ({ status: "refused", reason, message });

/** Whether the user always allows control on `site` here (never in an incognito tab). */
const alwaysAllowed = (guest: WebContents, site: string) =>
  !isIncognitoSession(guest.session) && savedSites().has(site);

async function askForGrant(host: WebContents, value: unknown): Promise<BrowserControlResult> {
  const parsed = browserControlAskSchema.safeParse(value);
  if (!parsed.success) return refused("failed", "Malformed browser control request");
  const { webContentsId, terminal } = parsed.data;
  const guest = hostedWebview(host, webContentsId);
  if (!guest) return refused("failed", "The tab is gone");
  const holder = grantOfGuest.get(guest.id);
  if (holder) return refused("held", `${holder.terminal.label} already controls this tab`);
  const site = await pageSite(guest);
  if (!site || guest.isDestroyed()) return refused("failed", "The tab has no web page to control");

  if (!alwaysAllowed(guest, site)) {
    const answer = await ask(
      guest,
      host,
      site,
      { kind: "grant", terminalLabel: terminal.label },
      BROWSER_CONTROL_ANSWER_MS,
    );
    if (answer === "timeout") return refused("timeout", "Nobody answered in Loxel in time");
    if (answer === "deny")
      return refused("denied", `The user declined control of ${siteLabel(site)}`);
    if (answer === "always" && !isIncognitoSession(guest.session)) {
      savedSites().add(site);
      saveSites();
    }
  }
  if (guest.isDestroyed()) return refused("failed", "The tab is gone");
  const other = grantOfGuest.get(guest.id);
  if (other) return refused("held", `${other.terminal.label} already controls this tab`);

  const grant: Grant = {
    token: randomBytes(32).toString("base64url"),
    browserId: randomUUID(),
    terminal,
    sites: new Set([site]),
    tabs: new Map(),
    connection: null,
    closeClient: null,
    refusedConnection: false,
    idle: null,
  };
  try {
    await joinTab(grant, guest, host);
  } catch (error) {
    console.warn("[browser-control] Could not attach to a tab:", error);
    return refused("failed", "Loxel could not attach to the tab");
  }
  grants.set(grant.token, grant);
  startIdle(grant);
  const { urls } = await ensureEndpoint();
  return { status: "allowed", endpoint: urls(grant.token, endpointGrant(grant)) };
}

// --- Tabs ---

async function joinTab(grant: Grant, guest: WebContents, host: WebContents): Promise<Tab> {
  if (holdsDebugger(guest, "freeze")) {
    // A frozen background page answers nothing: wake it first.
    await guest.debugger
      .sendCommand("Page.setWebLifecycleState", { state: "active" })
      .catch(() => {});
    releaseDebugger(guest, "freeze");
  }
  acquireDebugger(guest, "control");
  const info = (await guest.debugger.sendCommand("Target.getTargetInfo")) as {
    targetInfo?: { targetId?: string };
  };
  const targetId = info.targetInfo?.targetId;
  if (!targetId) {
    releaseDebugger(guest, "control");
    throw new Error("No target id");
  }

  const onMessage = (_event: unknown, method: string, params: unknown, sessionId?: string) => {
    if (tab.paused) return;
    grant.connection?.guestEvent(
      targetId,
      method,
      (params ?? {}) as Params,
      sessionId || undefined,
    );
  };
  const onDetach = () => {
    // Chromium dropped the attachment (the page is closing): the tab leaves the grant. Attaching
    // again here would be dropped again at once.
    if (!detachingDebugger(guest)) leaveTab(grant, tab);
  };
  const onNavigationStart = (details: {
    isMainFrame: boolean;
    isSameDocument: boolean;
    url: string;
  }) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    const site = siteOf(details.url);
    if (site && !grant.sites.has(site)) pause(grant, tab, site);
  };
  const onNavigated = (_event: unknown, url: string) => {
    const site = siteOf(url);
    if (tab.paused && (!site || grant.sites.has(site))) resume(grant, tab);
  };
  const onGone = () => leaveTab(grant, tab);

  const tab: Tab = {
    targetId,
    guest,
    host,
    paused: false,
    title: () => (guest.isDestroyed() ? "" : guest.getTitle()),
    url: () => (guest.isDestroyed() ? "" : guest.getURL()),
    send: (method, params, sessionId) => {
      const send = () => guest.debugger.sendCommand(method, params, sessionId);
      return method.startsWith("Input.") ? dispatchingControlInput(guest, send) : send();
    },
    release: () => {
      guest.debugger.off("message", onMessage);
      guest.debugger.off("detach", onDetach);
      guest.off("did-start-navigation", onNavigationStart);
      guest.off("did-redirect-navigation", onNavigationStart);
      guest.off("did-navigate", onNavigated);
      guest.off("destroyed", onGone);
    },
  };
  guest.debugger.on("message", onMessage);
  guest.debugger.on("detach", onDetach);
  guest.on("did-start-navigation", onNavigationStart);
  guest.on("did-redirect-navigation", onNavigationStart);
  guest.on("did-navigate", onNavigated);
  guest.once("destroyed", onGone);

  grant.tabs.set(guest.id, tab);
  grantOfGuest.set(guest.id, grant);
  grant.connection?.tabAvailable(tab);
  sendState(tab, grant);
  return tab;
}

function leaveTab(grant: Grant, tab: Tab): void {
  if (grant.tabs.get(tab.guest.id) !== tab) return;
  tab.release();
  grant.tabs.delete(tab.guest.id);
  grantOfGuest.delete(tab.guest.id);
  grant.connection?.tabGone(tab.targetId);
  if (!tab.guest.isDestroyed()) {
    releaseDebugger(tab.guest, "control");
    sendState(tab, null);
  }
  for (const [, prompt] of prompts.entries()) {
    if (prompt.guestId === tab.guest.id) prompt.answer("deny");
  }
  if (grant.tabs.size === 0) endGrant(grant);
}

/** The tab left the grant's sites: the client loses it, and its state, until the user allows the new site. */
function pause(grant: Grant, tab: Tab, site: string): void {
  if (!tab.paused) {
    tab.paused = true;
    grant.connection?.tabGone(tab.targetId);
    resetDebugger(tab.guest);
  }
  sendState(tab, grant);
  if (alwaysAllowed(tab.guest, site)) {
    grant.sites.add(site);
    return;
  }
  void ask(
    tab.guest,
    tab.host,
    site,
    { kind: "site", terminalLabel: grant.terminal.label },
    null,
  ).then((answer) => {
    if ((answer !== "allow" && answer !== "always") || !grantOfGuest.has(tab.guest.id)) return;
    grant.sites.add(site);
    if (answer === "always" && !isIncognitoSession(tab.guest.session)) {
      savedSites().add(site);
      saveSites();
    }
    const current = siteOf(tab.guest.getURL());
    if (!current || grant.sites.has(current)) resume(grant, tab);
  });
}

function resume(grant: Grant, tab: Tab): void {
  if (!tab.paused) return;
  tab.paused = false;
  grant.connection?.tabAvailable(tab);
  sendState(tab, grant);
}

/** A client asked for a new tab: open it next to the grant's first tab, asking for another site. */
let nextOpenRequest = 1;
const openRequests = new Map<number, (guest: WebContents, host: WebContents) => void>();

function createClientTab(grant: Grant, url: string): Promise<string> {
  const [first] = grant.tabs.values();
  if (!first) return Promise.reject(new Error("The grant has no tab to open a tab next to"));
  const requestId = nextOpenRequest++;
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      openRequests.delete(requestId);
      reject(new Error("Loxel did not open the tab"));
    }, FIRST_PAGE_MS);
    openRequests.set(requestId, (guest, host) => {
      clearTimeout(timer);
      void admitTab(grant, guest, host, siteOf(url), CLIENT_TAB_ANSWER_MS).then((tab) => {
        if (tab) return resolve(tab.targetId);
        closeTab(guest);
        reject(new Error(`The user did not allow control of ${url}`));
      }, reject);
    });
    first.host.send(BROWSER_CONTROL_OPEN_TAB, {
      requestId,
      fromWebContentsId: first.guest.id,
      url,
    });
  });
}

/**
 * Join a new tab to `grant`: at once on one of its sites (or a blank page), after asking on another
 * (`timeoutMs`, or until the page leaves). Resolves null when it didn't join.
 */
async function admitTab(
  grant: Grant,
  guest: WebContents,
  host: WebContents,
  site: string | null,
  timeoutMs: number | null,
): Promise<Tab | null> {
  if (!grants.has(grant.token) || grantOfGuest.has(guest.id)) return null;
  if (site && !grant.sites.has(site) && !alwaysAllowed(guest, site)) {
    const answer = await ask(
      guest,
      host,
      site,
      { kind: "site", terminalLabel: grant.terminal.label },
      timeoutMs,
    );
    if (answer !== "allow" && answer !== "always") return null;
    if (answer === "always" && !isIncognitoSession(guest.session)) {
      savedSites().add(site);
      saveSites();
    }
  }
  if (site) grant.sites.add(site);
  if (guest.isDestroyed() || !grants.has(grant.token) || grantOfGuest.has(guest.id)) return null;
  return joinTab(grant, guest, host);
}

function closeTab(guest: WebContents): void {
  const { hostWebContents: host } = guest;
  if (!guest.isDestroyed() && host && !host.isDestroyed()) {
    host.send(BROWSER_CONTROL_CLOSE_TAB, { webContentsId: guest.id });
  }
}

function tabOpened(event: IpcMainEvent, value: unknown): void {
  const parsed = browserControlTabOpenedSchema.safeParse(value);
  if (!parsed.success) return;
  const host = event.sender;
  const guest = hostedWebview(host, parsed.data.webContentsId);
  if (!guest) return;
  if (parsed.data.requestId !== undefined) {
    const open = openRequests.get(parsed.data.requestId);
    openRequests.delete(parsed.data.requestId);
    open?.(guest, host);
    return;
  }
  const opener = hostedWebview(host, parsed.data.openerWebContentsId);
  const grant = opener ? grantOfGuest.get(opener.id) : undefined;
  if (!grant) return;
  // A tab the controlled page opened joins on the grant's sites; on another site it asks.
  void pageSite(guest).then((site) => admitTab(grant, guest, host, site, null));
}

// --- Grants and their client ---

function startIdle(grant: Grant): void {
  if (grant.idle) clearTimeout(grant.idle);
  grant.idle = setTimeout(() => endGrant(grant), IDLE_MS);
}

function endGrant(grant: Grant): void {
  if (!grants.delete(grant.token)) return;
  if (grant.idle) clearTimeout(grant.idle);
  grant.closeClient?.();
  grant.connection = null;
  for (const tab of [...grant.tabs.values()]) leaveTab(grant, tab);
}

/** `Browser.getVersion`'s answer, whose fields `json/version` also names (in its own casing). */
function version(): Params {
  const userAgent = session.fromPartition(BROWSER_PARTITION).getUserAgent();
  const product = `Chrome/${process.versions.chrome}`;
  return {
    protocolVersion: "1.3",
    product,
    revision: "",
    userAgent,
    jsVersion: process.versions.v8,
  };
}

const visibleTabs = (grant: Grant) => [...grant.tabs.values()].filter((tab) => !tab.paused);

function endpointGrant(grant: Grant) {
  return {
    browserId: grant.browserId,
    version,
    list: () =>
      visibleTabs(grant).map((tab) => ({ id: tab.targetId, title: tab.title(), url: tab.url() })),
    connected: () => grant.connection !== null,
    refused: () => {
      grant.refusedConnection = true;
      sendGrantState(grant);
    },
    connect: (socket: { send: (data: string) => void; close: () => void }) => {
      if (grant.idle) clearTimeout(grant.idle);
      grant.idle = null;
      const connection = new ControlConnection(
        {
          sites: grant.sites,
          tabs: () => visibleTabs(grant),
          createTab: (url) => createClientTab(grant, url),
          closeTab: (targetId) => {
            const tab = [...grant.tabs.values()].find((t) => t.targetId === targetId);
            if (tab) closeTab(tab.guest);
          },
          disconnect: () => socket.close(),
          resetTab: (targetId) => {
            const tab = [...grant.tabs.values()].find((t) => t.targetId === targetId);
            if (tab) resetDebugger(tab.guest);
          },
          version,
        },
        (message) => socket.send(JSON.stringify(message)),
      );
      grant.connection = connection;
      grant.closeClient = socket.close;
      sendGrantState(grant);
      return {
        message: (data: string) => void connection.receive(data),
        closed: () => {
          if (grant.connection !== connection) return;
          grant.connection = null;
          grant.closeClient = null;
          // What the client set on its tabs goes with it; the next client starts clean.
          for (const tab of grant.tabs.values()) if (!tab.paused) resetDebugger(tab.guest);
          if (grants.has(grant.token)) {
            startIdle(grant);
            sendGrantState(grant);
          }
        },
      };
    },
  };
}

function ensureEndpoint(): Promise<ControlEndpoint> {
  endpoint ??= startControlEndpoint((token) => {
    const grant = grants.get(token);
    return grant ? endpointGrant(grant) : undefined;
  });
  return endpoint;
}

/** The grant holding the tab whose webview `id` the sending window hosts. */
function grantOfSender(event: IpcMainEvent, id: unknown): { grant: Grant; tab: Tab } | null {
  const guest = hostedWebview(event.sender, id);
  const grant = guest ? grantOfGuest.get(guest.id) : undefined;
  const tab = guest && grant?.tabs.get(guest.id);
  return grant && tab ? { grant, tab } : null;
}

export function installBrowserControl(): void {
  onAppWindowMessage(BROWSER_CONTROL_LISTEN, (event) => listening.add(event.sender));
  handleAppWindowInvoke(BROWSER_CONTROL_ASK, (event, ask) => askForGrant(event.sender, ask));
  onAppWindowMessage(BROWSER_CONTROL_RESPOND, (event, value) => {
    const parsed = browserControlRespondSchema.safeParse(value);
    if (!parsed.success) return;
    prompts.answered(event, parsed.data.id)?.answer(parsed.data.answer);
  });
  onAppWindowMessage(BROWSER_CONTROL_STOP, (event, id) => {
    const held = grantOfSender(event, id);
    if (held) endGrant(held.grant);
  });
  onAppWindowMessage(BROWSER_CONTROL_DISMISS_NOTICE, (event, id) => {
    const held = grantOfSender(event, id);
    if (!held) return;
    held.grant.refusedConnection = false;
    sendGrantState(held.grant);
  });
  onAppWindowMessage(BROWSER_CONTROL_TAB_OPENED, tabOpened);
  onAppWindowMessage(BROWSER_CONTROL_TERMINAL_ENDED, (_event, terminalId) => {
    if (typeof terminalId !== "string") return;
    for (const grant of [...grants.values()]) if (grant.terminal.id === terminalId) endGrant(grant);
  });
  handleAppWindowInvoke(BROWSER_CONTROL_SITES_GET, () => [...savedSites()].toSorted());
  onAppWindowMessage(BROWSER_CONTROL_SITE_REVOKE, (_event, site) => {
    if (typeof site !== "string" || !savedSites().delete(site)) return;
    saveSites();
    for (const grant of [...grants.values()]) if (grant.sites.has(site)) endGrant(grant);
  });
}
