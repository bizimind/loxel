import { describe, expect, mock, test } from "bun:test";

import type { IpcMainEvent, WebContents } from "electron";

import { OS_LOXEL_LINK, OS_LOXEL_LINK_LISTEN, OS_LOXEL_LINK_TAKEN } from "./ipc-channels";

type Listener = (event: IpcMainEvent) => void;
const ipcListeners = new Map<string, Listener>();
void mock.module("electron", () => ({
  BrowserWindow: { fromWebContents: (contents: WebContents) => windowOf(contents) },
  ipcMain: { on: (channel: string, listener: Listener) => ipcListeners.set(channel, listener) },
}));

const { fakeWindow, mainFrameEvent, windowOf } = await import("../test/fake-app-windows");
const { fakeEmitter } = await import("../test/fake-browser-panels");
const { installOSLoxelLinks, showLinkFromOS, trackOSLoxelLinks } = await import("./os-loxel-links");
const { lastUsedAppWindow, registerAppWindow } = await import("./app-windows");
installOSLoxelLinks();

const LINK = { worktreeId: "0f8fad5b-d9cb-469f-a165-70867728950e", tabId: "terminal-1" };
const LATER = { ...LINK, tabId: null };

function openWindow() {
  const sent: unknown[] = [];
  const contents = fakeWindow({
    ...fakeEmitter(),
    send: (channel: string, link: unknown) => sent.push([channel, link]),
  });
  const page = { ...fakeEmitter(), hostWebContents: contents } as unknown as WebContents;
  trackOSLoxelLinks(contents);
  trackOSLoxelLinks(page);
  const typedIn = (target: WebContents) => {
    const preventDefault = mock();
    target.emit("before-input-event", { preventDefault } as never, { type: "keyDown" } as never);
    return preventDefault.mock.calls.length === 0;
  };
  return {
    contents,
    sent,
    /** Whether a key typed in the window, and one typed in its browser page, get through. */
    keysPass: () => [typedIn(contents), typedIn(page)],
    listen: () => ipcListeners.get(OS_LOXEL_LINK_LISTEN)!(mainFrameEvent(contents)),
    take: () => ipcListeners.get(OS_LOXEL_LINK_TAKEN)!(mainFrameEvent(contents)),
  };
}

describe("links from other apps", () => {
  test("discard what the user types until the window has dropped its focus", () => {
    const win = openWindow();
    win.listen();
    expect(win.keysPass()).toEqual([true, true]);
    showLinkFromOS(win.contents, LINK);
    expect(win.sent).toEqual([[OS_LOXEL_LINK, LINK]]);
    expect(win.keysPass()).toEqual([false, false]);
    win.take();
    expect(win.keysPass()).toEqual([true, true]);
  });

  test("that are refused still take the focus away", () => {
    const win = openWindow();
    showLinkFromOS(win.contents, null);
    win.listen();
    expect(win.sent).toEqual([[OS_LOXEL_LINK, null]]);
    expect(win.keysPass()).toEqual([false, false]);
    win.take();
    win.listen();
    expect(win.sent).toHaveLength(1);
  });

  test("leave other windows' keys alone", () => {
    const [win, other] = [openWindow(), openWindow()];
    win.listen();
    other.listen();
    showLinkFromOS(win.contents, LINK);
    expect(other.keysPass()).toEqual([true, true]);
  });

  test("wait for the window's page, the last one only, and leave its shortcuts meanwhile", () => {
    const win = openWindow();
    showLinkFromOS(win.contents, LINK);
    showLinkFromOS(win.contents, LATER);
    expect(win.sent).toEqual([]);
    expect(win.keysPass()).toEqual([true, true]);
    win.listen();
    expect(win.sent).toEqual([[OS_LOXEL_LINK, LATER]]);
    expect(win.keysPass()).toEqual([false, false]);
  });

  test("survive a reload of the window, but are not followed twice", () => {
    const win = openWindow();
    win.listen();
    win.contents.emit("did-navigate", {} as never, "", 200, "");
    showLinkFromOS(win.contents, LINK);
    expect(win.sent).toEqual([]);
    win.listen();
    expect(win.sent).toHaveLength(1);
    win.take();
    win.listen();
    expect(win.sent).toHaveLength(1);
  });

  test("go to the window used last", () => {
    const open = () => {
      const win = { ...fakeEmitter() } as unknown as Electron.BrowserWindow;
      registerAppWindow(win);
      return win;
    };
    const [first, second] = [open(), open()];
    expect(lastUsedAppWindow()).toBe(second);
    first.emit("focus");
    expect(lastUsedAppWindow()).toBe(first);
    first.emit("closed");
    expect(lastUsedAppWindow()).toBe(second);
  });
});
