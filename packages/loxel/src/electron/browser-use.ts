/**
 * `loxel browser <command>`: Loxel's own commands for a grant's tabs, run here with Playwright
 * connected to the grant's own endpoint, so they pass the same command filter as any CDP client.
 * The connection stays open between commands while they come, so element refs from one
 * `snapshot` stay valid for the next `click`. It counts as the grant's one client: while it is open
 * another program can't connect, and it closes after a few idle minutes. See
 * docs/BROWSER_CONTROL_SPEC.md#loxel-browser.
 */
import type { Browser, BrowserContext, Page } from "playwright-core";

import type {
  BrowserUseCommand,
  BrowserUseReply,
  BrowserUseRequest,
} from "../api/browser-use-model";

/** A session closes after this long without a command, freeing the grant for other clients. */
const SESSION_IDLE_MS = 5 * 60_000;
/** How long an action waits for its element. */
const ACTION_TIMEOUT_MS = 15_000;
/** Console messages and requests kept between reads. */
const MAX_LOG_LINES = 500;
const MAX_WAIT_SECONDS = 60;

interface UseSession {
  browser: Browser;
  context: BrowserContext;
  current: Page | null;
  console: string[];
  network: string[];
  idle: ReturnType<typeof setTimeout> | null;
}

/** Open sessions, by the grant's HTTP endpoint. */
const sessions = new Map<string, Promise<UseSession>>();

const keep = (lines: string[], line: string) => {
  lines.push(line);
  if (lines.length > MAX_LOG_LINES) lines.shift();
};

function watch(session: UseSession, page: Page): void {
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  page.on("console", (message) => keep(session.console, `[${message.type()}] ${message.text()}`));
  page.on("pageerror", (error) => keep(session.console, `[pageerror] ${error.message}`));
  page.on("requestfinished", (request) => {
    void request.response().then((response) => {
      keep(session.network, `${request.method()} ${response?.status() ?? "-"} ${request.url()}`);
    });
  });
  page.on("requestfailed", (request) => {
    keep(
      session.network,
      `${request.method()} failed ${request.url()} (${request.failure()?.errorText ?? ""})`,
    );
  });
}

async function openSession(endpoint: string): Promise<UseSession> {
  // Loaded on first use: it is large, and most runs never drive a tab this way.
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(endpoint);
  const [context] = browser.contexts();
  if (!context) {
    await browser.close();
    throw new Error("The grant has no tab");
  }
  const session: UseSession = {
    browser,
    context,
    current: null,
    console: [],
    network: [],
    idle: null,
  };
  for (const page of context.pages()) watch(session, page);
  session.current = context.pages().at(-1) ?? null;
  // A tab that joins, or comes back from a pause, becomes current if the current one is gone.
  context.on("page", (page) => {
    watch(session, page);
    if (!session.current || session.current.isClosed()) session.current = page;
  });
  browser.on("disconnected", () => {
    if (session.idle) clearTimeout(session.idle);
    sessions.delete(endpoint);
  });
  return session;
}

function sessionFor(endpoint: string): Promise<UseSession> {
  let session = sessions.get(endpoint);
  if (!session) {
    session = openSession(endpoint);
    sessions.set(endpoint, session);
    session.catch(() => sessions.delete(endpoint));
  }
  return session;
}

/** End the session of a grant that ended. */
export function closeBrowserUse(endpoint: string): void {
  void sessions.get(endpoint)?.then((session) => session.browser.close().catch(() => {}));
  sessions.delete(endpoint);
}

function currentPage(session: UseSession): Page {
  const open = session.context.pages();
  if (!session.current || session.current.isClosed()) session.current = open.at(-1) ?? null;
  if (!session.current) {
    throw new Error(
      "No tab to act on: the tab may be paused on a site the user hasn't allowed yet. Run `loxel browser tabs`.",
    );
  }
  return session.current;
}

/** An element by the ref a snapshot printed (`e12`, or `f1e3` inside a frame). */
function element(page: Page, ref: string | undefined) {
  if (!ref || !/^[a-z]?\d*e\d+$/.test(ref)) {
    throw new Error(
      `Expected an element ref from \`loxel browser snapshot\`, such as e12, not "${ref ?? ""}"`,
    );
  }
  return page.locator(`aria-ref=${ref}`);
}

function need(args: string[], index: number, what: string): string {
  const value = args[index];
  if (value === undefined) throw new Error(`Missing ${what}`);
  return value;
}

/** Wait for text on the page, or for a number of seconds (up to a minute). */
async function wait(page: Page, what: string): Promise<string> {
  if (/^\d+(\.\d+)?$/.test(what)) {
    const seconds = Math.min(Number(what), MAX_WAIT_SECONDS);
    await page.waitForTimeout(seconds * 1000);
    return `Waited ${seconds}s`;
  }
  await page.getByText(what).first().waitFor({ timeout: 30_000 });
  return `"${what}" is on the page`;
}

async function snapshot(page: Page): Promise<string> {
  const tree = await page.ariaSnapshot({ mode: "ai" });
  return `Page: ${page.url()}\nTitle: ${await page.title()}\n\n${tree}`;
}

/** What a tab list shows: each tab's index, title and URL, the current one marked. */
async function listTabs(session: UseSession): Promise<string> {
  const pages = session.context.pages();
  if (pages.length === 0)
    return "No tabs: they may be paused on sites the user hasn't allowed yet.";
  const lines = await Promise.all(
    pages.map(async (page, index) => {
      const marker = page === session.current ? "*" : " ";
      return `${marker} ${index}: ${await page.title()} (${page.url()})`;
    }),
  );
  return lines.join("\n");
}

/** Commands about the session's tabs and logs rather than one page. */
type SessionCommand = "tabs" | "tab" | "new-tab" | "console" | "network";
/** Commands on the current page (`stop` is the grant's, handled before these). */
type PageCommand = Exclude<BrowserUseCommand, SessionCommand | "stop">;

const SESSION_COMMANDS: ReadonlySet<BrowserUseCommand> = new Set<SessionCommand>([
  "tabs",
  "tab",
  "new-tab",
  "console",
  "network",
]);
const isSessionCommand = (command: BrowserUseCommand): command is SessionCommand =>
  SESSION_COMMANDS.has(command);

const text = (output: string): BrowserUseReply => ({ output });

async function run(session: UseSession, request: BrowserUseRequest): Promise<BrowserUseReply> {
  const { command } = request;
  if (command === "stop") throw new Error("stop ends the grant, not the session");
  if (isSessionCommand(command)) return runOnSession(session, command, request.args);
  return runOnPage(session, currentPage(session), command, request);
}

async function runOnSession(
  session: UseSession,
  command: SessionCommand,
  args: string[],
): Promise<BrowserUseReply> {
  switch (command) {
    case "tabs":
      return text(await listTabs(session));
    case "tab": {
      const page = session.context.pages()[Number(need(args, 0, "the tab's index"))];
      if (!page) throw new Error("No tab with that index: run `loxel browser tabs`");
      session.current = page;
      return text(await listTabs(session));
    }
    case "new-tab": {
      const page = await session.context.newPage();
      session.current = page;
      if (args[0]) await page.goto(args[0]);
      return text(`Opened ${page.url()}`);
    }
    case "console":
      return text(session.console.splice(0).join("\n") || "No console messages");
    case "network":
      return text(session.network.splice(0).join("\n") || "No requests");
    default: {
      const _exhaustive: never = command;
      throw new Error(`Unknown command ${String(_exhaustive)}`);
    }
  }
}

async function runOnPage(
  session: UseSession,
  page: Page,
  command: PageCommand,
  request: BrowserUseRequest,
): Promise<BrowserUseReply> {
  const { args } = request;
  switch (command) {
    case "snapshot":
      return text(await snapshot(page));
    case "click":
      await element(page, args[0]).click();
      return text(`Clicked ${args[0]}`);
    case "dblclick":
      await element(page, args[0]).dblclick();
      return text(`Double-clicked ${args[0]}`);
    case "hover":
      await element(page, args[0]).hover();
      return text(`Hovered over ${args[0]}`);
    case "fill":
      await element(page, args[0]).fill(need(args, 1, "the text"));
      return text(`Filled ${args[0]}`);
    case "select":
      await element(page, args[0]).selectOption(args.slice(1));
      return text(`Selected ${args.slice(1).join(", ")} in ${args[0]}`);
    case "check":
      await element(page, args[0]).check();
      return text(`Checked ${args[0]}`);
    case "uncheck":
      await element(page, args[0]).uncheck();
      return text(`Unchecked ${args[0]}`);
    case "type":
      await page.keyboard.type(need(args, 0, "the text"));
      return text("Typed");
    case "press":
      await page.keyboard.press(need(args, 0, "the key"));
      return text(`Pressed ${args[0]}`);
    case "goto":
      await page.goto(need(args, 0, "the URL"));
      return text(`At ${page.url()}`);
    case "back":
      await page.goBack();
      return text(`At ${page.url()}`);
    case "forward":
      await page.goForward();
      return text(`At ${page.url()}`);
    case "reload":
      await page.reload();
      return text(`At ${page.url()}`);
    case "wait":
      return text(await wait(page, need(args, 0, "the text or seconds")));
    case "screenshot": {
      const png = await page.screenshot({ fullPage: request.full === true });
      return { output: "", png: png.toString("base64") };
    }
    case "eval": {
      const result: unknown = await page.evaluate(need(args, 0, "the expression"));
      return text(JSON.stringify(result, null, 2) ?? "undefined");
    }
    case "close-tab":
      await page.close();
      session.current = null;
      return text(await listTabs(session));
    default: {
      const _exhaustive: never = command;
      throw new Error(`Unknown command ${String(_exhaustive)}`);
    }
  }
}

/** A command's failure, worded for the client: the only error text the endpoint sends back. */
export class BrowserUseError extends Error {}

/** A target that went away under a command is a tab that paused or closed: say what to do. */

function explain(error: unknown): BrowserUseError {
  const message =
    error instanceof Error ? (error.message.split("\n")[0] ?? "") : "The command failed";
  if (
    /Target page, context or browser has been closed|Target closed|has been closed/.test(message)
  ) {
    return new BrowserUseError(
      "The tab paused or closed: if it went to another site, the user is asked about it in Loxel. Run `loxel browser tabs`.",
    );
  }
  if (/\b409\b|in use by another client/.test(message)) {
    return new BrowserUseError(
      "Another program is connected to this tab's control. Close it first.",
    );
  }
  return new BrowserUseError(message);
}

/** Run a `loxel browser` command on the grant reached at `endpoint`. */
export async function runBrowserUse(
  endpoint: string,
  request: BrowserUseRequest,
): Promise<BrowserUseReply> {
  let session: UseSession;
  try {
    session = await sessionFor(endpoint);
  } catch (error) {
    throw explain(error);
  }
  if (session.idle) clearTimeout(session.idle);
  try {
    return await run(session, request);
  } catch (error) {
    throw explain(error);
  } finally {
    session.idle = setTimeout(() => closeBrowserUse(endpoint), SESSION_IDLE_MS);
  }
}
