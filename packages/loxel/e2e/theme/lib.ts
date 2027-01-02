/**
 * Shared plumbing for theme screenshots. Each file in `panels/` exports a `PanelShot` that stages
 * one panel or area of Loxel; `shoot.ts` runs it in a fresh headless Chromium context (so the
 * window starts from the default layout) against the stack started by `stack.sh`.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { Locator, Page } from "@playwright/test";

import { sessionAuthorization } from "@/session-client";

/**
 * The stack's Vite dev server. The shots reach the server through its proxy too: the page as a
 * browser does, through the access link Vite prints ({@link accessLink}); the scripts' own calls
 * with the stack server's secret ({@link stackAuthorization}), which the proxy forwards.
 */
export const BASE_URL = "http://127.0.0.1:5173";

/** The work directory `stack.sh` was started with, which {@link targetThemeStack} sets. */
let stackWorkDir: string | null = null;

/** Point these helpers at the stack `stack.sh` started with `workDir`, before any other call. */
export function targetThemeStack(workDir: string): void {
  stackWorkDir = workDir;
}

function workDirOfStack(): string {
  if (!stackWorkDir) throw new Error("Call targetThemeStack(workDir) first");
  return stackWorkDir;
}

/**
 * The header with the stack server's secret, from its token file. Read on each call: the stack
 * restarts its server when idle, which then makes a new one.
 */
export function stackAuthorization(): { Authorization: string } {
  return sessionAuthorization(resolve(workDirOfStack(), "state"));
}

/** The access link the stack's Vite printed last to `vite.log` (see src/dev-proxy.ts). */
export function accessLink(): string {
  const log = readFileSync(resolve(workDirOfStack(), "vite.log"), "utf8");
  const link = log
    .match(/Open Loxel: (\S+)/g)
    ?.at(-1)
    ?.slice("Open Loxel: ".length);
  if (!link) throw new Error("The stack's Vite has printed no access link yet");
  return link;
}

export interface ShotContext {
  page: Page;
  /** Absolute path of the fixture repo (see fixture.ts). */
  fixture: string;
  /** This page's window ID, for server calls that target a window. */
  windowId: string;
  /** Open a fixture file (path relative to the repo) the way `loxel <file>` does. */
  open: (relativePath: string) => Promise<void>;
  /** Open a terminal panel in the fixture and type `command` into its shell. */
  openTerminal: (command?: string) => Promise<void>;
  /** Run a command-palette action by its visible name. */
  runCommand: (name: string) => Promise<void>;
  /** Call the Loxel server API directly (JSON in and out). */
  api: (path: string, init?: { method?: string; body?: unknown }) => Promise<unknown>;
  /** Wait for network, fonts and two animation frames. */
  settle: () => Promise<void>;
}

export interface PanelShot {
  /** One-line description of what the shot shows; shown in the report. */
  description: string;
  /** Stage the panel. Return a locator to clip the screenshot to it, or nothing for the window. */
  run: (ctx: ShotContext) => Promise<Locator | void>;
}

export function fixturePath(workDir: string): string {
  return resolve(workDir, "fixture/orbit-shop");
}

/** Store key holding the token `seed.ts` gives the stack's server; the work dir keeps a copy. */
export const STACK_TOKEN_KEY = "theme-stack-token";

export function stackTokenPath(workDir: string): string {
  return resolve(workDir, "stack-token");
}

/**
 * Throw unless the server behind BASE_URL is the theme stack started with `workDir`. Shots seed
 * settings, add the fixture project and clear notifications, so they must never reach a
 * developer's own dev server on the same port.
 */
export async function assertThemeStack(workDir: string): Promise<void> {
  const expected = await Bun.file(stackTokenPath(workDir))
    .text()
    .catch(() => null);
  const stored = (await api(`/api/stores/${STACK_TOKEN_KEY}`).catch(() => null)) as {
    value?: unknown;
  } | null;
  if (expected === null || stored?.value !== expected) {
    throw new Error(
      `The server behind ${BASE_URL} is not the theme stack started with ${workDir}; start it with e2e/theme/stack.sh`,
    );
  }
}

export async function api(path: string, init?: { method?: string; body?: unknown }) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method: init?.method ?? (init?.body === undefined ? "GET" : "POST"),
    headers: {
      ...stackAuthorization(),
      ...(init?.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${path} → ${res.status}: ${text}`);
  return text ? (JSON.parse(text) as unknown) : null;
}

/** Load Loxel, activate the fixture project and wait for the center dockview. */
export async function waitForLoxel(page: Page): Promise<void> {
  // The link sets the cookie that lets this page through Vite's proxy, then leads to BASE_URL.
  await page.goto(accessLink());
  await page.getByRole("button", { name: "Settings" }).waitFor({ state: "visible" });
  await settle(page);
  const gitButton = page.locator('[title="Git"]').first();
  if (!(await gitButton.isVisible())) {
    const sidebar = page.locator('[data-focus-area="worktrees"]').first();
    const firstProject = sidebar
      .locator(
        'button[title]:not([title="Home"]):not([title="Add project"]):not([title="Collapse sidebar"]):not([title="Expand sidebar"])',
      )
      .first();
    await firstProject.waitFor({ state: "visible", timeout: 15_000 });
    await firstProject.click();
    await gitButton.waitFor({ state: "visible", timeout: 15_000 });
  }
  await page
    .getByRole("button", { name: "New Terminal" })
    .first()
    .waitFor({ state: "visible", timeout: 15_000 });
  await settle(page);
}

const pending = new WeakMap<Page, Set<unknown>>();

/** Track in-flight HTTP requests (Vite's HMR socket never idles, so `networkidle` can't be used). */
export function trackRequests(page: Page): void {
  const inflight = new Set<unknown>();
  pending.set(page, inflight);
  page.on("request", (r) => inflight.add(r));
  page.on("requestfinished", (r) => inflight.delete(r));
  page.on("requestfailed", (r) => inflight.delete(r));
}

/**
 * Click a tool panel's toggle by its title. The side panels' toggles hide in a notch that opens on
 * hover, so those are hovered open first, then left closed again before the shot.
 */
export async function clickPanelToggle(page: Page, title: string): Promise<void> {
  const notchToggle = page.locator(`.side-notch [title="${title}"]`);
  if ((await notchToggle.count()) === 0) {
    await page.locator(`[title="${title}"]`).first().click();
    return;
  }
  await page.locator(".side-notch").hover();
  await notchToggle.click();
  await page.mouse.move(page.viewportSize()!.width / 2, page.viewportSize()!.height / 2);
  await page.waitForFunction(
    () => (document.querySelector(".side-notch")?.getBoundingClientRect().width ?? 0) < 20,
  );
}

/** Wait until no HTTP request has been in flight for 400 ms (at most 10 s), then fonts and paint. */
export async function settle(page: Page): Promise<void> {
  const inflight = pending.get(page);
  if (inflight) {
    const deadline = Date.now() + 10_000;
    let quietSince = Date.now();
    while (Date.now() < deadline) {
      if (inflight.size > 0) quietSince = Date.now();
      else if (Date.now() - quietSince >= 400) break;
      await page.waitForTimeout(50);
    }
  }
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((r) => {
      requestAnimationFrame(() => requestAnimationFrame(r));
    });
  });
}
