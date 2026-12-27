import { beforeEach, describe, expect, mock, test } from "bun:test";

import type { IpcMainEvent, WebContents, WebFrameMain } from "electron";

import {
  LOXEL_LINK_CLICKED,
  LOXEL_LINK_CONFIRM,
  LOXEL_LINK_FOLLOW,
  SITE_ACCESS_LISTEN,
  SITE_ACCESS_REQUEST,
  SITE_ACCESS_RESPOND,
  SITE_ACCESS_SET_SITES,
  SITE_ACCESS_WITHDRAWN,
} from "./ipc-channels";

type Handler = (event: IpcMainEvent, value?: unknown) => unknown;
const ipcHandlers = new Map<string, Handler>();
void mock.module("electron", () => ({
  BrowserWindow: { fromWebContents: (contents: WebContents) => windowOf(contents) },
  ipcMain: {
    on: (channel: string, listener: Handler) => ipcHandlers.set(channel, listener),
    handle: (channel: string, listener: Handler) => ipcHandlers.set(channel, listener),
  },
  app: {},
}));

const { windowOf } = await import("../test/fake-app-windows");
const { afterMicrotasks, fakeGuest, fakeHost, sendSites } =
  await import("../test/fake-browser-panels");
const { installSiteAccess, trackWebviewSiteAccess } = await import("./browser-site-access");
const { handleWebviewLoxelLinks, installLoxelLinks } = await import("./browser-loxel-links");
const { trackUserActivation } = await import("./user-activation");
installSiteAccess();
installLoxelLinks();

const channels = {
  handlers: ipcHandlers,
  listen: SITE_ACCESS_LISTEN,
  setSites: SITE_ACCESS_SET_SITES,
  request: SITE_ACCESS_REQUEST,
  respond: SITE_ACCESS_RESPOND,
  withdrawn: SITE_ACCESS_WITHDRAWN,
};

const SITE = "https://board.example";
const WIDGET = "https://widget.example";
const worktreeId = "0f8fad5b-d9cb-469f-a165-70867728950e";
const LINK = `loxel://open/worktree/${worktreeId}/tab/terminal-1`;
const TARGET = { worktreeId, tabId: "terminal-1" };

/** A frame, `parent`'s if it has one, whose sandbox may leave it no origin. */
const frame = (url: string, origin = new URL(url).origin, parent: WebFrameMain | null = null) =>
  ({ url, origin, parent, detached: false }) as unknown as WebFrameMain;
const top = frame(`${SITE}/board`);

/** A browser panel on `SITE`, whose page the user can click in. */
function panel() {
  const window = fakeHost(channels);
  const page = fakeGuest(window.host, SITE);
  trackWebviewSiteAccess(page.guest);
  trackUserActivation(page.guest);
  handleWebviewLoxelLinks(page.guest);
  const press = () => page.emit("before-mouse-event", {}, { type: "mouseDown" });
  return {
    ...window,
    ...page,
    followed: () => window.sentOn(LOXEL_LINK_FOLLOW),
    press,
    /** The user clicks a link, which the preload in `from` reports. */
    click: (from = top, url: unknown = LINK) => {
      press();
      const event = { sender: page.guest, senderFrame: from } as unknown as IpcMainEvent;
      ipcHandlers.get(LOXEL_LINK_CLICKED)!(event, url);
    },
    /** `initiator` starts a navigation to `url`; returns whether main cancelled it. */
    navigateTo: (url = LINK, initiator: WebFrameMain | null = top) => {
      const preventDefault = mock();
      page.emit("will-frame-navigate", { url, initiator, preventDefault });
      return preventDefault.mock.calls.length > 0;
    },
    asked: (count: number) =>
      afterMicrotasks(() => window.requests().length === count, `prompt ${count}`),
    went: (count: number) =>
      afterMicrotasks(() => window.sentOn(LOXEL_LINK_FOLLOW).length === count, `link ${count}`),
  };
}

/** Let a refused link's work run out: longer than any link that is followed takes. */
async function settle() {
  for (let turn = 0; turn < 50; turn++) await Promise.resolve();
}

const allow = (...sites: string[]) =>
  sendSites(channels, {
    externalApps: Object.fromEntries(sites.map((site) => [site, { loxel: "allow" }])),
  });

beforeEach(() => sendSites(channels, {}));

describe("links into Loxel", () => {
  test("ask once per site, then are followed", async () => {
    const page = panel();
    page.click();
    await page.asked(1);
    expect(page.requests()[0]!.access).toEqual({ kind: "loxel-link", origin: SITE, opaque: null });
    expect(page.followed()).toEqual([]);
    page.respond(page.requests()[0]!.id, "allow");
    await page.went(1);
    page.click(top, `loxel://open/worktree/${worktreeId}`);
    await page.went(2);
    expect(page.followed()).toEqual([TARGET, { worktreeId, tabId: null }]);
    expect(page.requests()).toHaveLength(1);
  });

  test("navigations are always cancelled, and followed for the frame that started them", async () => {
    allow(SITE);
    const page = panel();
    expect(page.navigateTo("https://example.com/")).toBe(false);
    page.press();
    expect(page.navigateTo(LINK, frame("about:blank", SITE, top))).toBe(true);
    await page.went(1);
    page.press();
    expect(page.navigateTo("loxel://open/other")).toBe(true);
    expect(page.navigateTo(LINK, null)).toBe(true);
    await settle();
    expect(page.followed()).toEqual([TARGET]);
    expect(page.requests()).toEqual([]);
  });

  test("a script in another site's frame can't use a click made elsewhere in the page", async () => {
    allow(SITE, WIDGET);
    const page = panel();
    const send = mock();
    const widget = Object.assign(frame(`${WIDGET}/x`, WIDGET, top), { send });
    page.press();
    expect(page.navigateTo(LINK, widget)).toBe(true);
    await settle();
    expect(page.followed()).toEqual([]);
    // Its preload is asked, and reports the link as clicked if the user acted in the frame.
    expect(send.mock.calls).toEqual([[LOXEL_LINK_CONFIRM, LINK]]);
    // The click is still there for what it was meant for.
    page.navigateTo();
    await page.went(1);
  });

  test("allowing a site follows only the link that was answered", async () => {
    const [ignored, answered] = [panel(), panel()];
    ignored.click();
    await ignored.asked(1);
    answered.click();
    await answered.asked(1);
    answered.respond(answered.requests()[0]!.id, "allow");
    await answered.went(1);
    await settle();
    expect(ignored.followed()).toEqual([]);
    expect(ignored.withdrawn()).toHaveLength(1);
  });

  test("need a click or key press, which one link uses up", async () => {
    allow(SITE);
    const page = panel();
    page.navigateTo();
    await settle();
    expect(page.followed()).toEqual([]);
    page.click();
    page.navigateTo();
    page.navigateTo();
    await page.went(1);
    await settle();
    expect(page.followed()).toEqual([TARGET]);
  });

  test("an embedded frame asks as its own site, whatever the page was allowed", async () => {
    allow(SITE);
    const page = panel();
    page.click(frame(`${WIDGET}/x`, WIDGET, top));
    await page.asked(1);
    expect(page.requests()[0]!.access).toMatchObject({ origin: WIDGET });
  });

  test.each([
    [frame(`${WIDGET}/x`, "null", top), "A sandboxed page on widget.example"],
    [frame("about:srcdoc", "null", top), "A sandboxed page on board.example"],
    [frame("file:///Users/me/a%20b/board.html", "file://"), "The file board.html"],
  ])("a page with no origin is named and asks each time (%#)", async (from, opaque) => {
    sendSites(channels, { externalApps: { null: { loxel: "allow" } } });
    const page = panel();
    page.click(from);
    await page.asked(1);
    expect(page.requests()[0]!.access).toEqual({ kind: "loxel-link", origin: "null", opaque });
    page.respond(page.requests()[0]!.id, "allow");
    await page.went(1);
    page.click(from);
    await page.asked(2);
    page.respond(page.requests()[1]!.id, "block");
    page.click(from);
    await page.asked(3);
    expect(page.followed()).toEqual([TARGET]);
  });

  test("a page nothing can name is refused", async () => {
    const page = panel();
    page.click(frame("data:text/html,x", "null"));
    await settle();
    expect(page.requests()).toEqual([]);
  });

  test("while the bar asks, only the link clicked last is kept", async () => {
    const page = panel();
    page.click();
    await page.asked(1);
    page.click(top, `loxel://open/worktree/${worktreeId}`);
    await settle();
    page.respond(page.requests()[0]!.id, "allow-once");
    await page.went(1);
    await settle();
    expect(page.requests()).toHaveLength(1);
    expect(page.followed()).toEqual([{ worktreeId, tabId: null }]);
    page.click();
    await page.asked(2);
  });

  test("a blocked site is refused, and a page left behind", async () => {
    sendSites(channels, { externalApps: { [SITE]: { loxel: "block" } } });
    const blocked = panel();
    blocked.click();
    await settle();
    sendSites(channels, {});
    const left = panel();
    left.click();
    await left.asked(1);
    left.navigate("https://other.example");
    await settle();
    expect(left.withdrawn()).toHaveLength(1);
    expect([...blocked.followed(), ...blocked.requests(), ...left.followed()]).toEqual([]);
  });
});
