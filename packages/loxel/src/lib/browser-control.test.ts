import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import type { DockviewApi } from "dockview-react";

import type { BrowserControlAnswer } from "@/api/browser-control-model";
import * as api from "@/api/client";
import { localRef, localServerId } from "@/api/local-server";
import type { RunningTerminal } from "@/api/running-terminals-model";
import type { BrowserControlRequestData } from "@/api/ws-protocol";
import { layoutKeyOf } from "@/store/active-worktree";
import {
  resetBrowserControlStore,
  setBrowserControlState,
  takeBrowserControlIntent,
} from "@/store/browser-control";
import { closeBrowserPage, useBrowserPages } from "@/store/browser-pages";
import { setCenterApi } from "@/store/tools-bar";
import { stubElectronAPI } from "@/test/electron-api-stub";

import {
  requestBrowserControl,
  runBrowserControlIntent,
  syncBrowserControlTerminals,
} from "./browser-control";

const SERVER = localServerId();
const LAYOUT = layoutKeyOf(localRef("/wt/a"));
const ENDPOINT = { http: "http://127.0.0.1:1/t/", ws: "ws://127.0.0.1:1/t/devtools/browser/b" };

function fakePanel(id: string, component: string, title: string, params: object) {
  const panel = { id, title, params, api: { component }, group: { activePanel: null as unknown } };
  panel.group.activePanel = panel;
  return panel;
}

const APP = fakePanel("browser-app", "browser", "My App", { url: "http://localhost:3000/" });
const TERMINAL = fakePanel("terminal-t1", "terminal", "pnpm dev", { terminalId: "t1" });

/** The answers posted to the server, each as it is posted. */
let answers: BrowserControlAnswer[] = [];
let answered: () => Promise<BrowserControlAnswer>;

beforeEach(() => {
  answers = [];
  let notify = () => {};
  answered = () =>
    answers.length > 0
      ? Promise.resolve(answers[0]!)
      : new Promise((resolve) => {
          notify = () => resolve(answers[0]!);
        });
  spyOn(api, "answerBrowserControl").mockImplementation(async (_server, answer) => {
    answers.push(answer);
    notify();
  });
  const panels = [APP, TERMINAL];
  const center = {
    panels,
    activePanel: APP,
    getPanel: (id: string) => panels.find((panel) => panel.id === id),
  };
  setCenterApi(center as unknown as DockviewApi, LAYOUT);
});

afterEach(() => {
  mock.restore();
  setCenterApi(null);
  for (const id of Object.keys(useBrowserPages.getState().pages)) closeBrowserPage(id);
  resetBrowserControlStore();
  delete window.electronAPI;
});

const request = (data: Partial<BrowserControlRequestData>): BrowserControlRequestData => ({
  requestId: "r1",
  wtPath: null,
  ...data,
});

describe("browser control requests", () => {
  test("outside the desktop app, fail at once", async () => {
    await requestBrowserControl(SERVER, request({ tab: "My App" }));
    expect(answers).toEqual([
      {
        requestId: "r1",
        result: {
          status: "refused",
          reason: "failed",
          message: "Browser control needs the Loxel desktop app",
        },
      },
    ]);
  });

  test("for a tab nothing matches, fail saying so", async () => {
    window.electronAPI = stubElectronAPI();
    await requestBrowserControl(SERVER, request({ tab: "Docs" }));
    expect(answers[0]?.result).toEqual({
      status: "refused",
      reason: "failed",
      message: 'No open tab matches "Docs"',
    });
  });

  test("for an open tab, load its page and ask once it is ready, naming the terminal", async () => {
    const askBrowserControl = mock(async (_ask: unknown) => ({
      status: "allowed",
      endpoint: ENDPOINT,
    }));
    window.electronAPI = stubElectronAPI({ askBrowserControl });
    await requestBrowserControl(
      SERVER,
      request({ tab: "http://localhost:3000", terminalId: "t1" }),
    );
    expect(useBrowserPages.getState().pages["browser-app"]?.initialUrl).toBe(
      "http://localhost:3000/",
    );
    expect(answers).toEqual([]);

    // What the panel does once its webview is ready.
    const intent = takeBrowserControlIntent("browser-app");
    if (!intent) throw new Error("no intent recorded");
    runBrowserControlIntent(intent, 9);
    expect(await answered()).toEqual({
      requestId: "r1",
      result: { status: "allowed", endpoint: ENDPOINT },
    });
    expect(askBrowserControl).toHaveBeenCalledWith({
      webContentsId: 9,
      terminal: { id: "t1", label: "pnpm dev" },
    });
  });

  test("a tab already asked for refuses another request until then", async () => {
    window.electronAPI = stubElectronAPI();
    await requestBrowserControl(SERVER, request({ tab: "My App" }));
    await requestBrowserControl(SERVER, request({ requestId: "r2", tab: "My App" }));
    expect(answers).toEqual([
      {
        requestId: "r2",
        result: {
          status: "refused",
          reason: "failed",
          message: "Another request is waiting on this tab",
        },
      },
    ]);
  });

  test("a malformed answer from main, or a tab closed before asking, fails the request", async () => {
    window.electronAPI = stubElectronAPI({ askBrowserControl: async () => ({ status: "maybe" }) });
    runBrowserControlIntent({ kind: "ask", server: SERVER, requestId: "r1" }, 9);
    expect((await answered()).result).toMatchObject({ status: "refused", reason: "failed" });

    await requestBrowserControl(SERVER, request({ requestId: "r2", tab: "My App" }));
    closeBrowserPage("browser-app");
    expect(answers[1]).toEqual({
      requestId: "r2",
      result: {
        status: "refused",
        reason: "failed",
        message: "The tab closed before Loxel could ask",
      },
    });
  });

  test("names a program outside Loxel, and a terminal with no tab here, by Loxel's phrases", async () => {
    const askBrowserControl = mock(async (_ask: unknown) => ({
      status: "allowed",
      endpoint: ENDPOINT,
    }));
    window.electronAPI = stubElectronAPI({ askBrowserControl });
    runBrowserControlIntent({ kind: "ask", server: SERVER, requestId: "r1" }, 9);
    runBrowserControlIntent({ kind: "ask", server: SERVER, requestId: "r2", terminalId: "t9" }, 9);
    expect(askBrowserControl.mock.calls).toEqual([
      [{ webContentsId: 9, terminal: { label: "A program outside Loxel" } }],
      [{ webContentsId: 9, terminal: { id: "t9", label: "a terminal" } }],
    ]);
  });

  test("tells main about a tab opened for control once it is ready", () => {
    const browserControlTabOpened = mock();
    window.electronAPI = stubElectronAPI({ browserControlTabOpened });
    runBrowserControlIntent({ kind: "tab", requestId: 4 }, 9);
    runBrowserControlIntent({ kind: "tab", openerWebContentsId: 8 }, 10);
    expect(browserControlTabOpened.mock.calls).toEqual([
      [{ webContentsId: 9, requestId: 4 }],
      [{ webContentsId: 10, openerWebContentsId: 8 }],
    ]);
  });
});

describe("syncing the live terminals with main", () => {
  const terminal = (id: string): RunningTerminal => ({
    id,
    worktreePath: null,
    cwd: "/",
    otherHostBuild: false,
  });
  const control = {
    terminalLabel: "pnpm dev",
    paused: false,
    clientConnected: true,
    refusedConnection: false,
  };

  let liveTerminals: ReturnType<typeof mock<(ids: string[]) => void>>;
  beforeEach(() => {
    liveTerminals = mock((_ids: string[]) => {});
    window.electronAPI = stubElectronAPI({ browserControlLiveTerminals: liveTerminals });
  });

  test("without a controlled tab, fetch nothing", async () => {
    const getRunningTerminals = spyOn(api, "getRunningTerminals");
    await syncBrowserControlTerminals(SERVER);
    expect(getRunningTerminals).not.toHaveBeenCalled();
    expect(liveTerminals).not.toHaveBeenCalled();
  });

  test("with a controlled tab, send main every terminal the server has", async () => {
    setBrowserControlState({ webContentsId: 9, control });
    spyOn(api, "getRunningTerminals").mockResolvedValue([terminal("t1"), terminal("t2")]);
    await syncBrowserControlTerminals(SERVER);
    expect(liveTerminals).toHaveBeenCalledTimes(1);
    expect(liveTerminals).toHaveBeenCalledWith(["t1", "t2"]);
  });

  test("a failed fetch sends nothing, rather than a list that would end every grant", async () => {
    setBrowserControlState({ webContentsId: 9, control });
    spyOn(api, "getRunningTerminals").mockRejectedValue(new Error("server restarting"));
    await syncBrowserControlTerminals(SERVER);
    expect(liveTerminals).not.toHaveBeenCalled();
  });

  test("a sync a newer one overtook sends nothing", async () => {
    setBrowserControlState({ webContentsId: 9, control });
    const fetches: ((terminals: RunningTerminal[]) => void)[] = [];
    spyOn(api, "getRunningTerminals").mockImplementation(
      () =>
        new Promise((resolve) => {
          fetches.push(resolve);
        }),
    );
    const older = syncBrowserControlTerminals(SERVER);
    const newer = syncBrowserControlTerminals(SERVER);
    fetches[1]?.([terminal("t1"), terminal("t2")]);
    await newer;
    fetches[0]?.([terminal("t1")]);
    await older;
    expect(liveTerminals).toHaveBeenCalledTimes(1);
    expect(liveTerminals).toHaveBeenCalledWith(["t1", "t2"]);
  });
});
