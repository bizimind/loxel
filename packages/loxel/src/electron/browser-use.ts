/**
 * The Playwright half of `loxel browser-use <page> <command>`: commands that act on one controlled
 * page, run with Playwright connected to that page's own WebSocket (`devtools/page/<id>`, which sees
 * the page alone), so they pass the same command filter as any CDP client. Each page has its own
 * session, kept open between commands while they come, so element refs from one `snapshot` stay
 * valid for the next `click`; it closes after a few idle minutes. The page-level commands
 * (`pages`, `new-tab`, `close`, `endpoint`, `stop`) are `browser-control.ts`'s. See
 * docs/BROWSER_CONTROL_SPEC.md#loxel-browser-use.
 */
import type { Browser, Page } from "playwright-core";

import type {
  BrowserUseCommand,
  BrowserUseReply,
  BrowserUseRequest,
} from "../api/browser-use-model";

/** A session closes after this long without a command, freeing the page for other clients. */
const SESSION_IDLE_MS = 5 * 60_000;
/** How long an action waits for its element. */
const ACTION_TIMEOUT_MS = 15_000;
/** Console messages and requests kept between reads. */
const MAX_LOG_LINES = 500;
const MAX_WAIT_SECONDS = 60;

/** A command's failure, worded for the client: the only error text the endpoint sends back. */
export class BrowserUseError extends Error {}

/** Commands about the page in Loxel rather than in it, which `browser-control.ts` runs. */
export type PageCommand = "pages" | "new-tab" | "close" | "endpoint" | "stop";
const PAGE_COMMANDS: ReadonlySet<BrowserUseCommand> = new Set<PageCommand>([
  "pages",
  "new-tab",
  "close",
  "endpoint",
  "stop",
]);
export const isPageCommand = (command: BrowserUseCommand): command is PageCommand =>
  PAGE_COMMANDS.has(command);

/** The commands this module runs, with Playwright. */
export type PlaywrightCommand = Exclude<BrowserUseCommand, PageCommand>;

/** Reads of what the session collected, which need no page. */
type LogCommand = "console" | "network";
const isLogCommand = (command: PlaywrightCommand): command is LogCommand =>
  command === "console" || command === "network";

interface UseSession {
  browser: Browser;
  console: string[];
  network: string[];
  idle: ReturnType<typeof setTimeout> | null;
}

/** Open sessions, by page secret. */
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

async function openSession(key: string, ws: string): Promise<UseSession> {
  // Loaded on first use: it is large, and most runs never drive a page this way.
  const { chromium } = await import("playwright-core");
  const browser = await chromium.connectOverCDP(ws);
  const session: UseSession = { browser, console: [], network: [], idle: null };
  const [context] = browser.contexts();
  for (const page of context?.pages() ?? []) watch(session, page);
  // The page comes back as a new Playwright page after a pause.
  context?.on("page", (page) => watch(session, page));
  browser.on("disconnected", () => {
    if (session.idle) clearTimeout(session.idle);
    sessions.delete(key);
  });
  return session;
}

function sessionFor(key: string, ws: string): Promise<UseSession> {
  let session = sessions.get(key);
  if (!session) {
    session = openSession(key, ws);
    sessions.set(key, session);
    session.catch(() => sessions.delete(key));
  }
  return session;
}

/** End the session of a page that left control. */
export function closeBrowserUse(key: string): void {
  void sessions.get(key)?.then((session) => session.browser.close().catch(() => {}));
  sessions.delete(key);
}

/** The session's page: the one page it sees, unless that page is paused. */
function sessionPage(session: UseSession): Page {
  const page = session.browser
    .contexts()[0]
    ?.pages()
    .find((candidate) => !candidate.isClosed());
  if (!page) {
    throw new BrowserUseError(
      "The page is paused on a site the user hasn't allowed yet: they are asked in Loxel. Try again once they answer.",
    );
  }
  return page;
}

/** An element by the ref a snapshot printed (`e12`, or `f1e3` inside a frame). */
function element(page: Page, ref: string | undefined) {
  if (!ref || !/^[a-z]?\d*e\d+$/.test(ref)) {
    throw new BrowserUseError(
      `Expected an element ref from \`loxel browser-use <page> snapshot\`, such as e12, not "${ref ?? ""}"`,
    );
  }
  return page.locator(`aria-ref=${ref}`);
}

function need(args: string[], index: number, what: string): string {
  const value = args[index];
  if (value === undefined) throw new BrowserUseError(`Missing ${what}`);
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

const text = (output: string): BrowserUseReply => ({ output });

async function run(
  session: UseSession,
  command: PlaywrightCommand,
  request: BrowserUseRequest,
): Promise<BrowserUseReply> {
  const { args } = request;
  if (isLogCommand(command)) {
    const lines = (command === "console" ? session.console : session.network).splice(0);
    return text(
      lines.join("\n") || (command === "console" ? "No console messages" : "No requests"),
    );
  }
  const page = sessionPage(session);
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
    default: {
      const _exhaustive: never = command;
      throw new BrowserUseError(`Unknown command ${String(_exhaustive)}`);
    }
  }
}

/** A target that went away under a command is a page that paused or closed: say what to do. */
function explain(error: unknown): BrowserUseError {
  if (error instanceof BrowserUseError) return error;
  const message =
    error instanceof Error ? (error.message.split("\n")[0] ?? "") : "The command failed";
  if (
    /Target page, context or browser has been closed|Target closed|has been closed/.test(message)
  ) {
    return new BrowserUseError(
      "The page paused or closed: if it went to another site, the user is asked about it in Loxel. Run `loxel browser-use <page> pages`.",
    );
  }
  if (/\b409\b|Another client controls/.test(message)) {
    return new BrowserUseError(
      "Another program is connected to this page's control. Close it first.",
    );
  }
  return new BrowserUseError(message);
}

/** Run a Playwright command on the page whose session is `key`, reached at its WebSocket `ws`. */
export async function runBrowserUse(
  key: string,
  ws: string,
  command: PlaywrightCommand,
  request: BrowserUseRequest,
): Promise<BrowserUseReply> {
  let session: UseSession;
  try {
    session = await sessionFor(key, ws);
  } catch (error) {
    throw explain(error);
  }
  if (session.idle) clearTimeout(session.idle);
  try {
    return await run(session, command, request);
  } catch (error) {
    throw explain(error);
  } finally {
    session.idle = setTimeout(() => closeBrowserUse(key), SESSION_IDLE_MS);
  }
}
