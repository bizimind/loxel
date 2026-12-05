/**
 * Browser control: a terminal, with the user's approval, controls browser panel tabs through a
 * standard CDP endpoint (`browser-control-endpoint.ts`). A grant is a set of tabs and a set of
 * approved sites, and belongs to the terminal that asked; each tab has its own secret, carried by
 * its page id (`api/browser-page-id.ts`). This module asks the user
 * (a bar in the tab, through the shared permission prompts), keeps the grants, pauses a tab that
 * navigates to a site its grant doesn't cover, joins tabs a controlled page or its client opens,
 * tells the window what each tab's indicator shows, and keeps the sites the user always allows,
 * encrypted with `safeStorage`. See docs/BROWSER_CONTROL_SPEC.md.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { type IpcMainEvent, type WebContents, app, safeStorage, session } from "electron";

import {
  BROWSER_CONTROL_ANSWER_MS,
  type BrowserControlRefusal,
  type BrowserControlResult,
} from "../api/browser-control-model";
import { PAGE_SECRET_BYTES, formatPageId } from "../api/browser-page-id";
import {
  type BrowserUseReply,
  type BrowserUseRequest,
  browserUseRequestSchema,
} from "../api/browser-use-model";
import { onAppWindowMessage, handleAppWindowInvoke } from "./app-windows";
import {
  type BrowserUseOutcome,
  type ClientView,
  type ControlEndpoint,
  type EndpointPage,
  startControlEndpoint,
} from "./browser-control-endpoint";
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
import { isWebUrl, siteFromPage, siteLabel, urlInSites } from "./browser-site";
import { BrowserUseError, closeBrowserUse, isPageCommand, runBrowserUse } from "./browser-use";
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
  BROWSER_CONTROL_LIVE_TERMINALS,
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
  /** The page's secret: what its page id carries, and its endpoint URLs (`browser-page-id.ts`). */
  secret: string;
  /** The page whose scope this one is in: itself, or the controlled page that opened it. */
  scope: string;
  /** The id in the page's WebSocket paths. */
  browserId: string;
  /** Undo this tab's listeners when it leaves the grant. */
  release: () => void;
}

/**
 * A CDP client of a grant, seeing either a page's scope (an endpoint a tool connected to) or one
 * page (`loxel browser-use`). Each tab has at most one client covering it.
 */
interface Client {
  covers: (tab: Tab) => boolean;
  connection: ControlConnection;
  close: () => void;
}

interface Grant {
  id: string;
  terminal: BrowserControlTerminal;
  sites: Set<string>;
  tabs: Map<number, Tab>;
  clients: Set<Client>;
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
/** Each controlled page, by its secret. */
const pages = new Map<string, { grant: Grant; tab: Tab }>();
/** Each controlled guest's grant. */
const grantOfGuest = new Map<number, Grant>();
/** Guests a grant is being made on, or that are joining one: one at a time per tab. */
const claimed = new Set<number>();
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
          if (typeof site === "string" && /^https?:\/\/\S+$/.test(site)) alwaysSites.add(site);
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

/** The client that sees `tab`, if one does. */
function clientOf(grant: Grant, tab: Tab): Client | undefined {
  for (const client of grant.clients) if (client.covers(tab)) return client;
  return undefined;
}

// --- Indicator ---

function sendState(tab: Tab, grant: Grant | null): void {
  if (tab.host.isDestroyed() || !listening.has(tab.host.id)) return;
  const state: BrowserControlState = {
    webContentsId: tab.guest.id,
    control: grant && {
      terminalLabel: grant.terminal.label,
      paused: tab.paused,
      clientConnected: clientOf(grant, tab) !== undefined,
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
      guest.off("did-redirect-navigation", onNavigation);
      guest.off("did-navigate", onCommit);
      guest.off("destroyed", onGone);
      prompts.withdraw(id);
      resolve(answer);
    };
    const onNavigation = (details: {
      isMainFrame: boolean;
      isSameDocument: boolean;
      url: string;
    }) => {
      if (
        details.isMainFrame &&
        !details.isSameDocument &&
        !urlInSites(details.url, new Set([site]))
      )
        settle("deny");
    };
    // A page that leaves the site while the bar asks, by a redirect or a commit included, takes
    // the question with it: an answer only ever covers the site the bar named.
    const onCommit = (_event: unknown, url: string) => {
      if (!urlInSites(url, new Set([site]))) settle("deny");
    };
    const onGone = () => settle("deny");
    guest.on("did-start-navigation", onNavigation);
    guest.on("did-redirect-navigation", onNavigation);
    guest.on("did-navigate", onCommit);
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

/** Whether the guest shows a web page, waiting for its first one (up to 30 seconds) if not yet. */
function waitForWebPage(guest: WebContents): Promise<boolean> {
  if (isWebUrl(guest.getURL())) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (shown: boolean) => {
      clearTimeout(timer);
      guest.off("did-navigate", onNavigate);
      guest.off("destroyed", onGone);
      resolve(shown);
    };
    const onNavigate = (_event: unknown, url: string) => {
      if (isWebUrl(url)) done(true);
    };
    const onGone = () => done(false);
    const timer = setTimeout(() => done(false), FIRST_PAGE_MS);
    guest.on("did-navigate", onNavigate);
    guest.once("destroyed", onGone);
  });
}

/** Whether a page at `url` may be controlled under `sites`: on one of them, or a blank page. */
const allowedUrl = (url: string, sites: ReadonlySet<string>) =>
  url === "about:blank" || urlInSites(url, sites);

/**
 * Whether the guest's committed page is one the grant covers: by its URL, and by the origin its
 * document runs as, since an `about:blank` or `blob:` page runs as the page that made it.
 */
function onGrant(guest: WebContents, sites: ReadonlySet<string>): boolean {
  const { origin } = guest.mainFrame;
  return allowedUrl(guest.getURL(), sites) && (origin === "null" || urlInSites(origin, sites));
}

/** Hold the guest's debugger for control, waking the page first if the budget froze it. */
async function holdForControl(guest: WebContents): Promise<void> {
  if (holdsDebugger(guest, "freeze")) {
    // A frozen background page answers nothing.
    await guest.debugger
      .sendCommand("Page.setWebLifecycleState", { state: "active" })
      .catch(() => {});
    releaseDebugger(guest, "freeze");
  }
  acquireDebugger(guest, "control");
}

/** Let go of a guest held for control that didn't join a grant. */
function releaseUnjoined(guest: WebContents): void {
  if (!guest.isDestroyed() && !grantOfGuest.has(guest.id)) releaseDebugger(guest, "control");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/**
 * The site of the guest's current page, from the registrable domain Chromium reports for it
 * (`Page.Frame.domainAndRegistry`). Needs the guest held for control.
 */
async function committedSite(guest: WebContents): Promise<string | null> {
  const result: unknown = await guest.debugger.sendCommand("Page.getFrameTree");
  const tree = isRecord(result) && isRecord(result.frameTree) ? result.frameTree : {};
  const frame = isRecord(tree.frame) ? tree.frame : {};
  const url = typeof frame.url === "string" ? frame.url : "";
  const domain = typeof frame.domainAndRegistry === "string" ? frame.domainAndRegistry : "";
  return siteFromPage(url, domain);
}

const refused = (reason: BrowserControlRefusal, message: string): BrowserControlResult => ({
  status: "refused",
  reason,
  message,
});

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
  if (claimed.has(guest.id)) return refused("held", "Another terminal is asking for this tab");
  // Claimed before the first wait, so two requests for one tab can't both end in a grant.
  claimed.add(guest.id);
  try {
    if (!(await waitForWebPage(guest))) {
      return refused("failed", "The tab has no web page to control");
    }
    await holdForControl(guest);
    const site = await committedSite(guest);
    if (!site) return refused("failed", "The tab has no web page to control");
    return await grantFor(guest, host, terminal, site);
  } catch (error) {
    console.warn("[browser-control] Could not attach to a tab:", error);
    return refused("failed", "Loxel could not attach to the tab");
  } finally {
    releaseUnjoined(guest);
    claimed.delete(guest.id);
  }
}

/** Ask about `site` (unless always allowed) and start a grant on the guest's tab. */
async function grantFor(
  guest: WebContents,
  host: WebContents,
  terminal: BrowserControlTerminal,
  site: string,
): Promise<BrowserControlResult> {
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
    id: randomUUID(),
    terminal,
    sites: new Set([site]),
    tabs: new Map(),
    clients: new Set(),
    refusedConnection: false,
    idle: null,
  };
  // The endpoint first: a page id is handed out only once a client can reach it.
  const { port } = await ensureEndpoint();
  const tab = await joinTab(grant, guest, host);
  grants.set(grant.id, grant);
  startIdle(grant);
  return { status: "allowed", page: formatPageId({ port, secret: tab.secret }) };
}

// --- Tabs ---

async function joinTab(
  grant: Grant,
  guest: WebContents,
  host: WebContents,
  scope?: string,
): Promise<Tab> {
  // Navigation listeners go on before any wait, so a navigation that starts meanwhile (a redirect,
  // the page the panel is loading) is seen; until the tab exists, it only marks the tab off-grant.
  let tab: Tab | null = null;
  let leftGrant = false;
  const onNavigationStart = (details: {
    isMainFrame: boolean;
    isSameDocument: boolean;
    url: string;
  }) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    if (allowedUrl(details.url, grant.sites)) return;
    if (tab) pause(grant, tab);
    else leftGrant = true;
  };
  const onNavigated = () => {
    if (!tab) return;
    if (onGrant(guest, grant.sites)) resume(grant, tab);
    else {
      pause(grant, tab);
      if (isWebUrl(guest.getURL())) void askForSite(grant, tab);
    }
  };
  guest.on("did-start-navigation", onNavigationStart);
  guest.on("did-redirect-navigation", onNavigationStart);
  // A navigation that pauses the tab may never commit: it became a download or was stopped, and
  // the tab still shows its page; or it failed, and an error page committed at its URL.
  const onLoadStopped = () => {
    if (tab?.paused && onGrant(guest, grant.sites)) resume(grant, tab);
  };
  const onLoadFailed = (
    _event: unknown,
    _code: number,
    _description: string,
    _url: string,
    isMainFrame: boolean,
  ) => {
    if (!isMainFrame || !tab?.paused) return;
    if (onGrant(guest, grant.sites)) resume(grant, tab);
    // An error page commits at the failed URL with no did-navigate: ask about its site, as a
    // commit would, rather than leave the tab paused without a question.
    else if (isWebUrl(guest.getURL())) void askForSite(grant, tab);
  };
  guest.on("did-navigate", onNavigated);
  guest.on("did-stop-loading", onLoadStopped);
  guest.on("did-fail-load", onLoadFailed);
  const dropNavigationListeners = () => {
    guest.off("did-start-navigation", onNavigationStart);
    guest.off("did-redirect-navigation", onNavigationStart);
    guest.off("did-navigate", onNavigated);
    guest.off("did-stop-loading", onLoadStopped);
    guest.off("did-fail-load", onLoadFailed);
  };

  let targetId: string | undefined;
  try {
    await holdForControl(guest);
    const info: unknown = await guest.debugger.sendCommand("Target.getTargetInfo");
    const target = isRecord(info) && isRecord(info.targetInfo) ? info.targetInfo : {};
    targetId = typeof target.targetId === "string" ? target.targetId : undefined;
  } finally {
    if (!targetId) dropNavigationListeners();
  }
  if (!targetId) throw new Error("No target id");
  const id = targetId;

  const onMessage = (_event: unknown, method: string, params: unknown, sessionId?: string) => {
    if (!tab || tab.paused) return;
    clientOf(grant, tab)?.connection.guestEvent(
      id,
      method,
      isRecord(params) ? params : {},
      sessionId || undefined,
    );
  };
  const onDetach = () => {
    // Chromium dropped the attachment (the page is closing): the tab leaves the grant. Attaching
    // again here would be dropped again at once.
    if (tab && !detachingDebugger(guest)) leaveTab(grant, tab);
  };
  const onGone = () => {
    if (tab) leaveTab(grant, tab);
  };

  const secret = randomBytes(PAGE_SECRET_BYTES).toString("base64url");
  tab = {
    targetId: id,
    guest,
    host,
    paused: false,
    secret,
    scope: scope ?? secret,
    browserId: randomUUID(),
    title: () => (guest.isDestroyed() ? "" : guest.getTitle()),
    url: () => (guest.isDestroyed() ? "" : guest.getURL()),
    send: (method, params, sessionId) => {
      const send = () => guest.debugger.sendCommand(method, params, sessionId);
      return method.startsWith("Input.") ? dispatchingControlInput(guest, send) : send();
    },
    release: () => {
      guest.debugger.off("message", onMessage);
      guest.debugger.off("detach", onDetach);
      dropNavigationListeners();
      guest.off("destroyed", onGone);
    },
  };
  guest.debugger.on("message", onMessage);
  guest.debugger.on("detach", onDetach);
  guest.once("destroyed", onGone);

  if (grantOfGuest.has(guest.id)) {
    tab.release();
    throw new Error("Another grant took the tab");
  }
  grant.tabs.set(guest.id, tab);
  grantOfGuest.set(guest.id, grant);
  pages.set(secret, { grant, tab });
  // The page may already be off the grant: a redirect or a navigation while the bar asked.
  if (leftGrant || !onGrant(guest, grant.sites)) {
    tab.paused = true;
    resetDebugger(guest);
    if (isWebUrl(guest.getURL())) void askForSite(grant, tab);
  } else {
    clientOf(grant, tab)?.connection.tabAvailable(tab);
  }
  sendState(tab, grant);
  return tab;
}

function leaveTab(grant: Grant, tab: Tab): void {
  if (grant.tabs.get(tab.guest.id) !== tab) return;
  const client = clientOf(grant, tab);
  tab.release();
  grant.tabs.delete(tab.guest.id);
  pages.delete(tab.secret);
  closeBrowserUse(tab.secret);
  if (grantOfGuest.get(tab.guest.id) === grant) grantOfGuest.delete(tab.guest.id);
  client?.connection.tabGone(tab.targetId);
  if (!tab.guest.isDestroyed()) {
    releaseDebugger(tab.guest, "control");
    sendState(tab, null);
  }
  for (const [, prompt] of prompts.entries()) {
    if (prompt.guestId === tab.guest.id) prompt.answer("deny");
  }
  if (grant.tabs.size === 0) endGrant(grant);
}

/**
 * The tab started loading a page off the grant's sites: the client loses it, and what it set on it,
 * before the page commits. Once the page commits, the bar asks about its site (`askForSite`).
 */
function pause(grant: Grant, tab: Tab): void {
  if (tab.paused) return;
  tab.paused = true;
  clientOf(grant, tab)?.connection.tabGone(tab.targetId);
  resetDebugger(tab.guest);
  sendState(tab, grant);
}

/** A paused tab committed a page off the grant's sites: ask whether to add the site. */
async function askForSite(grant: Grant, tab: Tab): Promise<void> {
  const site = await committedSite(tab.guest).catch(() => null);
  if (!site || !tab.paused || grantOfGuest.get(tab.guest.id) !== grant) return;
  if (!alwaysAllowed(tab.guest, site)) {
    const answer = await ask(
      tab.guest,
      tab.host,
      site,
      { kind: "site", terminalLabel: grant.terminal.label },
      null,
    );
    if ((answer !== "allow" && answer !== "always") || grantOfGuest.get(tab.guest.id) !== grant) {
      return;
    }
    if (answer === "always" && !isIncognitoSession(tab.guest.session)) {
      savedSites().add(site);
      saveSites();
    }
  }
  grant.sites.add(site);
  if (onGrant(tab.guest, grant.sites)) resume(grant, tab);
}

function resume(grant: Grant, tab: Tab): void {
  if (!tab.paused) return;
  tab.paused = false;
  clientOf(grant, tab)?.connection.tabAvailable(tab);
  sendState(tab, grant);
}

/**
 * A client asked for a new tab: open it next to `from`, in `from`'s scope, asking first for another
 * site. Resolves the joined tab.
 */
let nextOpenRequest = 1;
const openRequests = new Map<number, (guest: WebContents, host: WebContents) => void>();

function createClientTab(grant: Grant, url: string, from: Tab): Promise<Tab> {
  if (url !== "about:blank" && !isWebUrl(url)) {
    return Promise.reject(new BrowserUseError("Loxel's browser control opens only web pages"));
  }
  const requestId = nextOpenRequest++;
  return new Promise<Tab>((resolve, reject) => {
    const timer = setTimeout(() => {
      openRequests.delete(requestId);
      reject(new BrowserUseError("Loxel did not open the tab"));
    }, FIRST_PAGE_MS);
    openRequests.set(requestId, (guest, host) => {
      clearTimeout(timer);
      void admitTab(grant, guest, host, isWebUrl(url), CLIENT_TAB_ANSWER_MS, from.scope).then(
        (tab) => {
          if (tab) return resolve(tab);
          closeTab(guest);
          reject(new BrowserUseError(`The user did not allow control of ${url}`));
        },
        reject,
      );
    });
    from.host.send(BROWSER_CONTROL_OPEN_TAB, { requestId, fromWebContentsId: from.guest.id, url });
  });
}

/**
 * Join a new tab to `grant`: at once on one of its sites (or a blank page, when `webPage` is
 * false), after asking on another (`timeoutMs`, or until the page leaves). Resolves null when it
 * didn't join.
 */
async function admitTab(
  grant: Grant,
  guest: WebContents,
  host: WebContents,
  webPage: boolean,
  timeoutMs: number | null,
  scope: string,
): Promise<Tab | null> {
  const open = () => grants.has(grant.id) && !guest.isDestroyed() && !grantOfGuest.has(guest.id);
  if (!open() || claimed.has(guest.id)) return null;
  claimed.add(guest.id);
  try {
    if (webPage && !(await waitForWebPage(guest))) return null;
    await holdForControl(guest);
    if (webPage && !urlInSites(guest.getURL(), grant.sites)) {
      const site = await committedSite(guest);
      if (!site) return null;
      if (!alwaysAllowed(guest, site)) {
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
      grant.sites.add(site);
    }
    return open() ? await joinTab(grant, guest, host, scope) : null;
  } finally {
    releaseUnjoined(guest);
    claimed.delete(guest.id);
  }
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
    // A tab that came after its request gave up is nobody's: close it.
    if (open) open(guest, host);
    else closeTab(guest);
    return;
  }
  const opener = hostedWebview(host, parsed.data.openerWebContentsId);
  const grant = opener ? grantOfGuest.get(opener.id) : undefined;
  const openerTab = opener ? grant?.tabs.get(opener.id) : undefined;
  if (!grant || !openerTab) return;
  // A tab the controlled page opened joins on the grant's sites, in its opener's scope; on another
  // site it asks.
  void admitTab(grant, guest, host, true, null, openerTab.scope);
}

// --- Grants and their client ---

function startIdle(grant: Grant): void {
  if (grant.idle) clearTimeout(grant.idle);
  grant.idle = setTimeout(() => endGrant(grant), IDLE_MS);
}

function endGrant(grant: Grant): void {
  if (!grants.delete(grant.id)) return;
  if (grant.idle) clearTimeout(grant.idle);
  for (const client of [...grant.clients]) client.close();
  grant.clients.clear();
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

/** The tabs of `tab`'s scope, in the grant: the page and the pages it opened. */
const scopeTabs = (grant: Grant, tab: Tab) =>
  [...grant.tabs.values()].filter((other) => other.scope === tab.scope);

/** Which tabs a client of `view` on `tab` sees. */
function coverage(tab: Tab, view: ClientView): (other: Tab) => boolean {
  return view === "page" ? (other) => other === tab : (other) => other.scope === tab.scope;
}

function pageListing(grant: Grant, tab: Tab, port: number): string {
  return scopeTabs(grant, tab)
    .map((other) => {
      const paused = other.paused ? " [paused: waiting for the user]" : "";
      return `${formatPageId({ port, secret: other.secret })}  ${other.title()}  (${other.url()})${paused}`;
    })
    .join("\n");
}

/** A page-level `loxel browser-use` command, or one for Playwright on the page alone. */
async function runCommand(
  grant: Grant,
  tab: Tab,
  request: BrowserUseRequest,
): Promise<BrowserUseReply> {
  const { port, urls } = await ensureEndpoint();
  const page = endpointPage(grant, tab);
  const { command } = request;
  if (!isPageCommand(command)) {
    return runBrowserUse(tab.secret, urls(tab.secret, page).pageWs, command, request);
  }
  switch (command) {
    case "stop":
      leaveTab(grant, tab);
      return { output: "Stopped controlling the page" };
    case "close":
      closeTab(tab.guest);
      return { output: "Closed the page's tab" };
    case "pages":
      return { output: pageListing(grant, tab, port) };
    case "new-tab": {
      const opened = await createClientTab(grant, request.args[0] ?? "about:blank", tab);
      return { output: formatPageId({ port, secret: opened.secret }) };
    }
    case "endpoint": {
      const { http, ws } = urls(tab.secret, page);
      return { output: request.ws === true ? ws : http };
    }
    default: {
      const _exhaustive: never = command;
      throw new BrowserUseError(`Unknown command ${String(_exhaustive)}`);
    }
  }
}

function endpointPage(grant: Grant, tab: Tab): EndpointPage {
  const clientConflicts = (view: ClientView) => {
    const covers = coverage(tab, view);
    return [...grant.tabs.values()].some((other) => covers(other) && clientOf(grant, other));
  };
  return {
    browserId: tab.browserId,
    version,
    list: () =>
      scopeTabs(grant, tab)
        .filter((other) => !other.paused)
        .map((other) => ({ id: other.targetId, title: other.title(), url: other.url() })),
    command: async (value: unknown): Promise<BrowserUseOutcome> => {
      const parsed = browserUseRequestSchema.safeParse(value);
      if (!parsed.success) return { ok: false, error: "Unknown browser command" };
      try {
        return { ok: true, reply: await runCommand(grant, tab, parsed.data) };
      } catch (error) {
        if (error instanceof BrowserUseError) return { ok: false, error: error.message };
        console.warn("[browser-control] A browser command failed:", error);
        return { ok: false, error: "The command failed" };
      }
    },
    admits: (view) => {
      if (!clientConflicts(view)) return true;
      grant.refusedConnection = true;
      sendGrantState(grant);
      return false;
    },
    connect: (view, socket) => {
      if (grant.idle) clearTimeout(grant.idle);
      grant.idle = null;
      const covers = coverage(tab, view);
      const visible = () =>
        [...grant.tabs.values()].filter((other) => covers(other) && !other.paused);
      const findTab = (targetId: string) =>
        [...grant.tabs.values()].find((other) => covers(other) && other.targetId === targetId);
      const connection = new ControlConnection(
        {
          sites: grant.sites,
          tabs: visible,
          createTab: async (url) => (await createClientTab(grant, url, tab)).targetId,
          closeTab: (targetId) => {
            const other = findTab(targetId);
            if (other) closeTab(other.guest);
          },
          disconnect: () => socket.close(),
          resetTab: (targetId) => {
            const other = findTab(targetId);
            if (other) resetDebugger(other.guest);
          },
          version,
        },
        (message) => socket.send(JSON.stringify(message)),
      );
      const client: Client = { covers, connection, close: socket.close };
      grant.clients.add(client);
      sendGrantState(grant);
      return {
        message: (data: string) => void connection.receive(data),
        closed: () => {
          if (!grant.clients.delete(client)) return;
          // What the client set on its tabs goes with it; the next client starts clean.
          for (const other of grant.tabs.values()) {
            if (covers(other) && !other.paused) resetDebugger(other.guest);
          }
          if (!grants.has(grant.id)) return;
          if (grant.clients.size === 0) startIdle(grant);
          sendGrantState(grant);
        },
      };
    },
  };
}

function ensureEndpoint(): Promise<ControlEndpoint> {
  endpoint ??= startControlEndpoint((secret) => {
    const page = pages.get(secret);
    return page ? endpointPage(page.grant, page.tab) : undefined;
  }).catch((error: unknown) => {
    // The next request tries again.
    endpoint = null;
    throw error;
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
  onAppWindowMessage(BROWSER_CONTROL_LIVE_TERMINALS, (_event, ids) => {
    if (!Array.isArray(ids) || !ids.every((id) => typeof id === "string")) return;
    const live = new Set(ids);
    for (const grant of [...grants.values()]) {
      if (grant.terminal.id !== undefined && !live.has(grant.terminal.id)) endGrant(grant);
    }
  });
  handleAppWindowInvoke(BROWSER_CONTROL_SITES_GET, () => [...savedSites()].toSorted());
  onAppWindowMessage(BROWSER_CONTROL_SITE_REVOKE, (_event, site) => {
    if (typeof site !== "string" || !savedSites().delete(site)) return;
    saveSites();
    for (const grant of [...grants.values()]) if (grant.sites.has(site)) endGrant(grant);
  });
}
