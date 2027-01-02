import { describe, expect, mock, test } from "bun:test";

import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from "electron";

import type { BrowserPagePlace } from "./browser-page-protocol";
import { BROWSER_PAGE_PLACE, BROWSER_PAGE_PROCESSES } from "./ipc-channels";

type Handler = (event: IpcMainEvent & IpcMainInvokeEvent, ...args: unknown[]) => unknown;
const handlers = new Map<string, Handler>();
const all: WebContents[] = [];
void mock.module("electron", () => ({
  ipcMain: {
    on: (channel: string, handler: Handler) => handlers.set(channel, handler),
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
  },
  webContents: {
    getAllWebContents: () => all,
    fromId: (id: number) => all.find((contents) => contents.id === id),
  },
  BrowserWindow: { fromWebContents: (contents: WebContents) => windowOf(contents) },
}));

const { fakeWindow, mainFrameEvent, windowOf } = await import("../test/fake-app-windows");
const { markIncognitoSession } = await import("./browser-partition");
const { installBrowserPageProcesses } = await import("./browser-page-processes");
installBrowserPageProcesses();

const first = fakeWindow({ id: 1 });
const second = fakeWindow({ id: 2 });

function openPage(
  host: WebContents,
  id: number,
  pid: number,
  frames: () => number[],
  session = {},
) {
  all.push({
    id,
    session,
    hostWebContents: host,
    getType: () => "webview",
    isDestroyed: () => false,
    getOSProcessId: () => pid,
    getTitle: () => `Page ${id}`,
    getURL: () => `https://${id}.test/`,
    mainFrame: {
      get framesInSubtree() {
        return frames().map((osProcessId) => ({ osProcessId }));
      },
    },
  } as unknown as WebContents);
}
const place = (windowId: string): BrowserPagePlace => ({
  worktreePath: "/w/task",
  windowId,
  panelId: "panel",
});
const tell = (host: WebContents, id: number, value: unknown) =>
  handlers.get(BROWSER_PAGE_PLACE)!(mainFrameEvent(host), id, value);
const list = () => handlers.get(BROWSER_PAGE_PROCESSES)!(mainFrameEvent(first));

describe("the processes of browser pages", () => {
  test("lists the pages of every window, each process once, without naming incognito ones", async () => {
    const incognito = {};
    markIncognitoSession(incognito);
    openPage(first, 10, 100, () => [100, 101, 101]);
    openPage(second, 11, 110, () => {
      throw new Error("Render frame was disposed");
    });
    openPage(second, 12, 120, () => [120], incognito);
    openPage(first, 13, 130, () => [130]);
    const faviconUrl = "https://10.test/icon.png";
    tell(first, 10, { ...place("w1"), faviconUrl });
    tell(second, 11, place("w2"));
    tell(second, 12, { ...place("w2"), faviconUrl });
    // Not this window's page, and not a place.
    tell(second, 13, place("w2"));
    tell(first, 13, { windowId: 1 });

    const worktreePath = "/w/task";
    expect(await list()).toEqual([
      {
        webContentsId: 10,
        worktreePath,
        pids: [100, 101],
        isFrozen: false,
        tab: { windowId: "w1", id: "panel", title: "Page 10", url: "https://10.test/", faviconUrl },
      },
      {
        webContentsId: 11,
        worktreePath,
        pids: [110],
        isFrozen: false,
        tab: { windowId: "w2", id: "panel", title: "Page 11", url: "https://11.test/" },
      },
      { webContentsId: 12, worktreePath, pids: [120], isFrozen: false, tab: null },
    ]);
  });
});
