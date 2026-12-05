/**
 * One CDP client's connection to a browser control grant. Loxel plays the browser target itself:
 * it lists and attaches the grant's tabs as `page` targets in one default browser context, answers
 * browser-level commands, and relays page-level commands, after `browser-control-commands.ts`
 * filters them, to each tab's DevTools attachment (`webContents.debugger`), along with the
 * events that come back. Child targets (frames, workers) pass only on the grant's sites. See
 * docs/BROWSER_CONTROL_SPEC.md#the-endpoint.
 */
import { randomBytes } from "node:crypto";

import { type CommandDecision, SessionLedger, decidePageCommand } from "./browser-control-commands";
import { cookieDomainInSites } from "./browser-site";

type Params = Record<string, unknown>;

/** The default browser context every controlled tab is reported in. */
export const BROWSER_CONTEXT_ID = "LOXEL-BROWSER-CONTROL-CONTEXT";
const BROWSER_TARGET_ID = "LOXEL-BROWSER-CONTROL-BROWSER";

/** A controlled tab, as the connection sees it. */
export interface ControlTab {
  targetId: string;
  title: () => string;
  url: () => string;
  /** Send a command on the tab's DevTools attachment (`sessionId`: a child target's). */
  send: (method: string, params: Params, sessionId?: string) => Promise<unknown>;
}

/** What the connection needs from its grant. */
export interface ControlGrantView {
  sites: ReadonlySet<string>;
  /** The tabs the client may see now (paused ones left out). */
  tabs: () => ControlTab[];
  /** Open a tab for `url` (asking first for a site outside the grant); resolves its target id. */
  createTab: (url: string) => Promise<string>;
  closeTab: (targetId: string) => void;
  /** The client detached from a tab: undo what it set there. */
  resetTab: (targetId: string) => void;
  /** End this client's connection (`Browser.close`), never Loxel. */
  disconnect: () => void;
  version: () => Params;
}

/** A message to the client. */
export type Send = (message: Params) => void;

interface ChildRoute {
  ledger: SessionLedger;
  /** The client session the child was attached under (the page's, or another child's). */
  parent: string;
  targetId: string;
}

interface PageRoute {
  tab: ControlTab;
  sessionId: string;
  ledger: SessionLedger;
  children: Map<string, ChildRoute>;
}

const isObject = (value: unknown): value is Params =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const newSessionId = () => randomBytes(16).toString("hex").toUpperCase();

/**
 * Child target types that may pass, when on the grant's sites: the page's workers, which can't
 * navigate. Frame targets never pass. Chromium isolates sites in processes, so a frame of the
 * page's own site lives in the page's process and is reached through the page's session; a frame
 * target is another site's, or one that may navigate to another site before its target says so.
 */
const CHILD_TYPES = new Set(["worker", "shared_worker", "service_worker"]);

export class ControlConnection {
  #autoAttach = false;
  #discover = false;
  readonly #pages = new Map<string, PageRoute>();
  readonly #pageByTarget = new Map<string, string>();
  /** Guest child session → its route, for events and commands. */
  readonly #children = new Map<string, { page: PageRoute; child: ChildRoute }>();

  constructor(
    private readonly grant: ControlGrantView,
    private readonly send: Send,
  ) {}

  /** A message from the client. */
  async receive(raw: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isObject(message) || typeof message.id !== "number" || typeof message.method !== "string")
      return;
    const { id, method } = message;
    const params = isObject(message.params) ? message.params : {};
    const sessionId = typeof message.sessionId === "string" ? message.sessionId : undefined;
    const reply = (result: unknown) =>
      this.send({ id, ...(sessionId ? { sessionId } : {}), result });
    const fail = (error: unknown) =>
      this.send({
        id,
        ...(sessionId ? { sessionId } : {}),
        error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
      });
    try {
      reply(await this.#command(method, params, sessionId));
    } catch (error) {
      fail(error);
    }
  }

  /** A tab joined the grant, or came back from a pause. */
  tabAvailable(tab: ControlTab): void {
    if (this.#discover)
      this.send({ method: "Target.targetCreated", params: { targetInfo: this.#info(tab, false) } });
    if (this.#autoAttach) this.#attach(tab);
  }

  /** A tab left the grant, paused, or closed. */
  tabGone(targetId: string): void {
    const sessionId = this.#pageByTarget.get(targetId);
    if (sessionId) {
      this.#dropPage(sessionId);
      this.send({ method: "Target.detachedFromTarget", params: { sessionId, targetId } });
    }
    if (this.#discover) this.send({ method: "Target.targetDestroyed", params: { targetId } });
  }

  /** An event from a tab's DevTools attachment (`guestSessionId`: a child target's, else none). */
  guestEvent(targetId: string, method: string, params: Params, guestSessionId?: string): void {
    const pageSessionId = this.#pageByTarget.get(targetId);
    if (!pageSessionId) return;
    const page = this.#pages.get(pageSessionId);
    if (!page) return;
    const child = guestSessionId ? this.#children.get(guestSessionId) : undefined;
    if (guestSessionId && !child) return;
    const clientSessionId = guestSessionId ?? page.sessionId;
    const ledger = child?.child.ledger ?? page.ledger;

    if (method.startsWith("Target.")) {
      this.#targetEvent(page, clientSessionId, method, params, guestSessionId);
      return;
    }
    const { events, commands } = ledger.event(method, params);
    for (const command of commands) {
      void page.tab.send(command.method, command.params, guestSessionId).catch(() => {});
    }
    for (const event of events) {
      this.send({ method: event.method, params: event.params, sessionId: clientSessionId });
    }
  }

  async #command(method: string, params: Params, sessionId?: string): Promise<unknown> {
    if (!sessionId) return this.#browserCommand(method, params);
    const page = this.#pages.get(sessionId);
    if (page) return this.#pageCommand(page, method, params, undefined, page.ledger);
    const child = this.#children.get(sessionId);
    if (child) return this.#pageCommand(child.page, method, params, sessionId, child.child.ledger);
    throw new Error(`No session with given id: ${sessionId}`);
  }

  async #pageCommand(
    page: PageRoute,
    method: string,
    params: Params,
    guestSessionId: string | undefined,
    ledger: SessionLedger,
  ): Promise<unknown> {
    switch (method) {
      case "Browser.getVersion":
        return this.grant.version();
      case "Storage.getCookies":
        return this.#grantCookies(page.tab);
      case "Target.getTargetInfo":
        return { targetInfo: this.#info(page.tab, true) };
      case "Target.detachFromTarget": {
        const child =
          typeof params.sessionId === "string" ? this.#children.get(params.sessionId) : undefined;
        if (!child || child.page !== page) throw new Error("No session with given id");
        return page.tab.send(method, params, guestSessionId);
      }
      default:
        break;
    }
    const decision: CommandDecision = decidePageCommand(method, params, ledger, this.grant.sites);
    if (decision.action === "refuse") throw new Error(decision.message);
    if (decision.action === "reply") return decision.result;
    const result = await page.tab.send(method, params, guestSessionId);
    return decision.result ? decision.result(result) : result;
  }

  async #browserCommand(method: string, params: Params): Promise<unknown> {
    switch (method) {
      case "Browser.getVersion":
        return this.grant.version();
      case "Browser.setDownloadBehavior":
      case "Target.activateTarget":
        return {};
      case "Browser.close":
        // After the answer goes out, as Chromium answers before it closes.
        setTimeout(() => this.grant.disconnect(), 0);
        return {};
      case "Target.getBrowserContexts":
        return { browserContextIds: [] };
      case "Target.setDiscoverTargets":
        this.#discover = params.discover === true;
        if (this.#discover) {
          for (const tab of this.grant.tabs()) {
            this.send({
              method: "Target.targetCreated",
              params: { targetInfo: this.#info(tab, false) },
            });
          }
        }
        return {};
      case "Target.getTargets":
        return { targetInfos: this.grant.tabs().map((tab) => this.#info(tab, false)) };
      case "Target.getTargetInfo": {
        const tab = this.#tab(params.targetId);
        if (tab) return { targetInfo: this.#info(tab, false) };
        if (params.targetId !== undefined) throw new Error("No target with given id found");
        return {
          targetInfo: {
            targetId: BROWSER_TARGET_ID,
            type: "browser",
            title: "",
            url: "",
            attached: true,
            canAccessOpener: false,
          },
        };
      }
      case "Target.setAutoAttach":
        if (params.flatten !== true)
          throw new Error("Loxel's browser control needs flat sessions (flatten: true)");
        this.#autoAttach = params.autoAttach === true;
        if (this.#autoAttach) for (const tab of this.grant.tabs()) this.#attach(tab);
        return {};
      case "Target.attachToTarget": {
        const tab = this.#tab(params.targetId);
        if (!tab) throw new Error("No target with given id found");
        if (params.flatten !== true)
          throw new Error("Loxel's browser control needs flat sessions (flatten: true)");
        return { sessionId: this.#attach(tab) };
      }
      case "Target.detachFromTarget": {
        const sessionId = typeof params.sessionId === "string" ? params.sessionId : undefined;
        const page = sessionId ? this.#pages.get(sessionId) : undefined;
        if (!page) throw new Error("No session with given id");
        this.#dropPage(page.sessionId);
        this.grant.resetTab(page.tab.targetId);
        this.send({
          method: "Target.detachedFromTarget",
          params: { sessionId: page.sessionId, targetId: page.tab.targetId },
        });
        return {};
      }
      case "Target.createTarget": {
        const url = typeof params.url === "string" && params.url ? params.url : "about:blank";
        return { targetId: await this.grant.createTab(url) };
      }
      case "Target.closeTarget": {
        const tab = this.#tab(params.targetId);
        if (!tab) throw new Error("No target with given id found");
        this.grant.closeTab(tab.targetId);
        return { success: true };
      }
      case "Storage.getCookies": {
        const tab = this.grant.tabs()[0];
        return tab ? this.#grantCookies(tab) : { cookies: [] };
      }
      case "Storage.setCookies": {
        const tab = this.grant.tabs()[0];
        if (!tab) throw new Error("Loxel's browser control: no tab to set cookies through");
        const page = this.#pages.get(this.#attachedSession(tab));
        const ledger = page?.ledger ?? new SessionLedger(this.grant.sites);
        const decision = decidePageCommand("Network.setCookies", params, ledger, this.grant.sites);
        if (decision.action === "refuse") throw new Error(decision.message);
        await tab.send("Network.setCookies", { cookies: params.cookies });
        return {};
      }
      default:
        throw new Error(`${method} is not allowed by Loxel's browser control`);
    }
  }

  #targetEvent(
    page: PageRoute,
    clientSessionId: string,
    method: string,
    params: Params,
    parentGuestSessionId?: string,
  ): void {
    switch (method) {
      case "Target.attachedToTarget": {
        const childSessionId = typeof params.sessionId === "string" ? params.sessionId : "";
        const info = isObject(params.targetInfo) ? params.targetInfo : {};
        const type = typeof info.type === "string" ? info.type : "";
        const url = typeof info.url === "string" ? info.url : "";
        const targetId = typeof info.targetId === "string" ? info.targetId : "";
        if (!CHILD_TYPES.has(type) || !page.ledger.allowsUrl(url)) {
          // A frame, another site's worker, or a target kind clients get no session for: let it run,
          // unseen.
          void page.tab.send("Runtime.runIfWaitingForDebugger", {}, childSessionId).catch(() => {});
          void page.tab
            .send("Target.detachFromTarget", { sessionId: childSessionId }, parentGuestSessionId)
            .catch(() => {});
          return;
        }
        const child: ChildRoute = {
          ledger: new SessionLedger(this.grant.sites),
          parent: clientSessionId,
          targetId,
        };
        this.#children.set(childSessionId, { page, child });
        page.children.set(childSessionId, child);
        this.send({ method, params, sessionId: clientSessionId });
        return;
      }
      case "Target.detachedFromTarget": {
        const childSessionId = typeof params.sessionId === "string" ? params.sessionId : "";
        if (!page.children.has(childSessionId)) return;
        this.#dropChild(page, childSessionId);
        this.send({ method, params, sessionId: clientSessionId });
        return;
      }
      case "Target.targetInfoChanged": {
        const info = isObject(params.targetInfo) ? params.targetInfo : {};
        const entry = [...page.children].find(([, child]) => child.targetId === info.targetId);
        if (!entry) return;
        const [childSessionId, child] = entry;
        if (typeof info.url === "string" && !page.ledger.allowsUrl(info.url)) {
          // A frame of the grant's sites moved to another site: its session goes.
          const parentGuest = this.#children.has(child.parent) ? child.parent : undefined;
          void page.tab
            .send("Target.detachFromTarget", { sessionId: childSessionId }, parentGuest)
            .catch(() => {});
          return;
        }
        this.send({ method, params, sessionId: clientSessionId });
        break;
      }
      default:
        // Discovery of other targets, crashes and old-style target messages stay with Loxel.
        break;
    }
  }

  /**
   * The browser context's cookies on the grant's sites. A page's attachment can't answer
   * `Storage.getCookies` (a browser-level command), so Loxel reads them all itself and filters.
   */
  async #grantCookies(tab: ControlTab): Promise<{ cookies: unknown[] }> {
    const result = await tab.send("Network.getAllCookies", {});
    const cookies = isObject(result) && Array.isArray(result.cookies) ? result.cookies : [];
    return {
      cookies: cookies.filter(
        (cookie: unknown) =>
          isObject(cookie) &&
          typeof cookie.domain === "string" &&
          cookieDomainInSites(cookie.domain, this.grant.sites),
      ),
    };
  }

  #attach(tab: ControlTab): string {
    const existing = this.#pageByTarget.get(tab.targetId);
    if (existing) return existing;
    const sessionId = newSessionId();
    const page: PageRoute = {
      tab,
      sessionId,
      ledger: new SessionLedger(this.grant.sites),
      children: new Map(),
    };
    this.#pages.set(sessionId, page);
    this.#pageByTarget.set(tab.targetId, sessionId);
    this.send({
      method: "Target.attachedToTarget",
      params: { sessionId, targetInfo: this.#info(tab, true), waitingForDebugger: false },
    });
    return sessionId;
  }

  #attachedSession(tab: ControlTab): string {
    return this.#pageByTarget.get(tab.targetId) ?? "";
  }

  #dropPage(sessionId: string): void {
    const page = this.#pages.get(sessionId);
    if (!page) return;
    for (const childSessionId of page.children.keys()) this.#children.delete(childSessionId);
    this.#pages.delete(sessionId);
    this.#pageByTarget.delete(page.tab.targetId);
  }

  #dropChild(page: PageRoute, childSessionId: string): void {
    page.children.delete(childSessionId);
    this.#children.delete(childSessionId);
  }

  #tab(targetId: unknown): ControlTab | undefined {
    return this.grant.tabs().find((tab) => tab.targetId === targetId);
  }

  #info(tab: ControlTab, attached: boolean): Params {
    return {
      targetId: tab.targetId,
      type: "page",
      title: tab.title(),
      url: tab.url(),
      attached: attached || this.#pageByTarget.has(tab.targetId),
      canAccessOpener: false,
      browserContextId: BROWSER_CONTEXT_ID,
    };
  }
}
