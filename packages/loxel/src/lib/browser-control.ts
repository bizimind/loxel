/**
 * The window's side of browser control requests (`loxel --browser-use`, see
 * docs/BROWSER_CONTROL_SPEC.md): open the page or find the tab a request names, have main ask the
 * user once the tab's webview is ready, and answer the server the request came from. Also opens
 * and closes the tabs main asks for on a controlled page's behalf.
 */
import type { DockviewApi } from "dockview-react";

import {
  type BrowserControlResult,
  MAX_REFUSAL_MESSAGE,
  browserControlResultSchema,
} from "@/api/browser-control-model";
import * as api from "@/api/client";
import { type RunningTerminal, terminalPanelId } from "@/api/running-terminals-model";
import type { ServerId } from "@/api/worktree-ref";
import type { BrowserControlRequestData } from "@/api/ws-protocol";
import { browserPanelParamsSchema } from "@/components/browser/BrowserPanel";
import { changeCenterLayout, inOrder } from "@/components/dockview/change-center-layout";
import {
  type BrowserControlOpenTab,
  type BrowserControlTerminal,
  MAX_TERMINAL_LABEL,
} from "@/electron/browser-control-protocol";
import type { LayoutKey } from "@/store/active-worktree";
import {
  type BrowserControlIntent,
  hasBrowserControlIntent,
  hasControlledTabs,
  onBrowserControlIntentDropped,
  setBrowserControlIntent,
  takeBrowserControlIntent,
} from "@/store/browser-control";
import {
  type BrowserPage,
  browserPageUrl,
  closeBrowserPage,
  getIncognitoTab,
  loadBrowserPage,
  newBrowserPanelId,
  useBrowserPages,
} from "@/store/browser-pages";
import { closeTabOf } from "@/store/closed-tabs";
import { getCenterApi, getCenterApiLayoutKey } from "@/store/tools-bar";

import {
  OUTSIDE_LOXEL_LABEL,
  UNKNOWN_TERMINAL_LABEL,
  matchBrowserTab,
} from "./browser-control-names";
import { frontendLog } from "./frontend-logger";
import { openUrl } from "./open-path";
import { type CenterLayout, openBrowserTab } from "./panel-creators";

const log = frontendLog.child("ui");

/**
 * The asking terminal as the prompt names it: by the title of this window's tab for terminal
 * `terminalId`, which the program in it can set, so it is a hint, not an identity.
 */
function askingTerminal(terminalId: string | undefined): BrowserControlTerminal {
  if (!terminalId) return { label: OUTSIDE_LOXEL_LABEL };
  const title = getCenterApi()?.getPanel(terminalPanelId(terminalId))?.title?.trim();
  return {
    id: terminalId,
    label: title ? title.slice(0, MAX_TERMINAL_LABEL) : UNKNOWN_TERMINAL_LABEL,
  };
}

function failed(message: string): BrowserControlResult {
  return { status: "refused", reason: "failed", message: message.slice(0, MAX_REFUSAL_MESSAGE) };
}

/** Tell `server` how its request `requestId` ended. */
function answer(server: ServerId, requestId: string, result: BrowserControlResult): void {
  api.answerBrowserControl(server, { requestId, result }).catch((error: unknown) => {
    log.warn("Could not answer a browser control request", {
      error: error instanceof Error ? error : undefined,
      requestId,
    });
  });
}

// A request whose tab closes before the user is asked.
onBrowserControlIntentDropped((_id, intent) => {
  if (intent.kind !== "ask") return;
  answer(intent.server, intent.requestId, failed("The tab closed before Loxel could ask"));
});

/** Have main ask the user to grant `terminal` control of webview `webContentsId`. */
async function askMain(
  webContentsId: number,
  terminal: BrowserControlTerminal,
): Promise<BrowserControlResult> {
  const electron = window.electronAPI;
  if (!electron) return failed("Browser control needs the Loxel desktop app");
  try {
    const parsed = browserControlResultSchema.safeParse(
      await electron.askBrowserControl({ webContentsId, terminal }),
    );
    if (parsed.success) return parsed.data;
    log.warn("Ignoring a malformed browser control result", { error: parsed.error.message });
    return failed("Loxel could not ask for control of the tab");
  } catch (error) {
    log.warn("Could not ask for browser control", {
      error: error instanceof Error ? error : undefined,
    });
    return failed(
      `Loxel could not ask for control of the tab: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** Act on a new panel's intent once its webview `webContentsId` is ready. */
export function runBrowserControlIntent(intent: BrowserControlIntent, webContentsId: number): void {
  if (intent.kind === "tab") {
    const { kind: _kind, ...opened } = intent;
    window.electronAPI?.browserControlTabOpened({ webContentsId, ...opened });
    return;
  }
  const terminal = askingTerminal(intent.terminalId);
  void askMain(webContentsId, terminal).then((result) =>
    answer(intent.server, intent.requestId, result),
  );
}

/** The browser panels of the center layout `cApi`, as `matchBrowserTab` sees them. */
function browserTabs(cApi: DockviewApi) {
  const { pages } = useBrowserPages.getState();
  return cApi.panels.flatMap((panel) => {
    if (panel.api.component !== "browser") return [];
    const parsed = browserPanelParamsSchema.safeParse(panel.params);
    const params = parsed.success ? parsed.data : undefined;
    const incognito = params?.incognito === true;
    const incognitoTab = incognito ? getIncognitoTab(panel.id) : undefined;
    const page: BrowserPage | undefined = pages[panel.id];
    const url = incognito ? incognitoTab?.url : page ? browserPageUrl(page) : params?.url;
    return [
      {
        id: panel.id,
        title: (incognito ? incognitoTab?.title : panel.title) ?? "",
        url: url ?? "",
        incognito,
        active: cApi.activePanel === panel,
        shown: panel.group.activePanel === panel,
      },
    ];
  });
}

/** Ask for the open tab `tab` names, in the layout shown. */
function askForTab(intent: Extract<BrowserControlIntent, { kind: "ask" }>, tab: string): void {
  const cApi = getCenterApi();
  const layoutKey = getCenterApiLayoutKey();
  const match = cApi && layoutKey ? matchBrowserTab(browserTabs(cApi), tab) : undefined;
  if (!match || !layoutKey || !match.url) {
    answer(intent.server, intent.requestId, failed(`No open tab matches "${tab}"`));
    return;
  }
  if (hasBrowserControlIntent(match.id)) {
    answer(intent.server, intent.requestId, failed("Another request is waiting on this tab"));
    return;
  }
  setBrowserControlIntent(match.id, intent);
  // A tab never shown since the layout was restored has no page yet.
  loadBrowserPage(match.id, { layoutKey, url: match.url, incognito: match.incognito });
}

/** Open `url` for a control request, as `loxel <url>` opens it. */
async function openForControl(
  server: ServerId,
  data: BrowserControlRequestData,
  intent: Extract<BrowserControlIntent, { kind: "ask" }>,
  url: string,
): Promise<void> {
  const panelId = newBrowserPanelId();
  const opened = await openUrl(server, data.wtPath, {
    url,
    placement: data.placement,
    focus: data.focus,
    ...(data.incognito ? { incognito: true } : {}),
    panelId,
    control: intent,
  });
  if (opened) return;
  takeBrowserControlIntent(panelId);
  closeBrowserPage(panelId);
  answer(server, data.requestId, failed("Loxel could not open the tab"));
}

/** Handle a `browser_control_request` from `server`. */
export async function requestBrowserControl(
  server: ServerId,
  data: BrowserControlRequestData,
): Promise<void> {
  const { requestId, terminalId, url, tab } = data;
  if (!window.electronAPI) {
    answer(server, requestId, failed("Browser control needs the Loxel desktop app"));
    return;
  }
  const intent: Extract<BrowserControlIntent, { kind: "ask" }> = {
    kind: "ask",
    server,
    requestId,
    ...(terminalId ? { terminalId } : {}),
  };
  if (url !== undefined) return openForControl(server, data, intent, url);
  if (tab !== undefined) return askForTab(intent, tab);
  answer(server, requestId, failed("The request names no page or tab"));
}

/** The loaded page whose webview is `webContentsId`. */
function pageOfWebContents(webContentsId: number): BrowserPage | undefined {
  return Object.values(useBrowserPages.getState().pages).find(
    (page) => page.webContentsId === webContentsId,
  );
}

/** Change `layoutKey`'s layout, whether or not it is on screen. */
function changeLayout(layoutKey: LayoutKey, change: (layout: CenterLayout) => void): void {
  inOrder(() => changeCenterLayout(layoutKey, (dv) => change({ dv, layoutKey }))).catch(
    (error: unknown) => {
      log.warn("Could not change a controlled page's tabs", {
        error: error instanceof Error ? error : undefined,
      });
    },
  );
}

/** Open a new tab next to a controlled page, in the background. */
export function openTabForControl({
  requestId,
  fromWebContentsId,
  url,
}: BrowserControlOpenTab): void {
  const page = pageOfWebContents(fromWebContentsId);
  if (!page) {
    log.warn("No browser tab to open a controlled tab from", { requestId });
    return;
  }
  const { id: sourcePanelId, incognito } = page;
  const control: BrowserControlIntent = { kind: "tab", requestId };
  changeLayout(page.layoutKey, (layout) => {
    openBrowserTab(url, { sourcePanelId, incognito, control }, layout);
  });
}

/** Close a controlled page's tab. */
export function closeTabForControl(webContentsId: number): void {
  const page = pageOfWebContents(webContentsId);
  if (!page) return;
  changeLayout(page.layoutKey, ({ dv, layoutKey }) => {
    const panel = dv.getPanel(page.id);
    if (panel) closeTabOf(layoutKey, panel);
  });
}

/** How many terminal syncs started, so only the latest one's list reaches main. */
let terminalSyncs = 0;

/**
 * Tell main every terminal `server` (the window's own) has, so the grants of terminals that ended
 * unreported (while the server restarted) end too. Only while this window shows a controlled tab.
 * A failed fetch sends nothing, since a wrong empty list would end every grant, and so does one a
 * newer sync overtook, whose list may lack a terminal started since.
 */
export async function syncBrowserControlTerminals(server: ServerId): Promise<void> {
  const electron = window.electronAPI;
  if (!electron || !hasControlledTabs()) return;
  terminalSyncs += 1;
  const sync = terminalSyncs;
  let terminals: RunningTerminal[];
  try {
    terminals = await api.getRunningTerminals(server, { programs: false });
  } catch (error) {
    log.warn("Could not list the terminals to end browser control of ended ones", {
      error: error instanceof Error ? error : undefined,
    });
    return;
  }
  if (sync !== terminalSyncs) return;
  electron.browserControlLiveTerminals(terminals.map(({ id }) => id));
}
