/**
 * The window's side of browser control requests (`loxel --control`, see
 * docs/BROWSER_CONTROL_SPEC.md): open the page or find the tab a request names, have main ask the
 * user once the tab's webview is ready, and answer the server the request came from. Also opens
 * and closes the tabs main asks for on a controlled page's behalf.
 */
import type { DockviewApi } from "dockview-react";

import { type BrowserControlResult, browserControlResultSchema } from "@/api/browser-control-model";
import * as api from "@/api/client";
import type { RunningTerminal } from "@/api/running-terminals-model";
import type { ServerId } from "@/api/worktree-ref";
import type { BrowserControlRequestData } from "@/api/ws-protocol";
import { browserPanelParamsSchema } from "@/components/browser/BrowserPanel";
import type {
  BrowserControlOpenTab,
  BrowserControlTerminal,
} from "@/electron/browser-control-protocol";
import { layoutWorktree } from "@/store/active-worktree";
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
  useBrowserPages,
} from "@/store/browser-pages";
import { closeCenterTab } from "@/store/closed-tabs";
import { getCenterApi, getCenterApiLayoutKey } from "@/store/tools-bar";

import {
  OUTSIDE_LOXEL_LABEL,
  UNKNOWN_TERMINAL_LABEL,
  matchBrowserTab,
} from "./browser-control-names";
import { frontendLog } from "./frontend-logger";
import { openUrl } from "./open-path";
import { newBrowserPanelId, openBrowserTab } from "./panel-creators";

const log = frontendLog.child("ui");

/** The largest label `browserControlTerminalSchema` takes. */
const MAX_LABEL_LENGTH = 200;

/**
 * The asking terminal as the prompt names it: by the title of this window's tab for terminal
 * `terminalId`, which the program in it can set, so it is a hint, not an identity.
 */
function askingTerminal(terminalId: string | undefined): BrowserControlTerminal {
  if (!terminalId) return { label: OUTSIDE_LOXEL_LABEL };
  const title = getCenterApi()?.getPanel(`terminal-${terminalId}`)?.title?.trim();
  return {
    id: terminalId,
    label: title ? title.slice(0, MAX_LABEL_LENGTH) : UNKNOWN_TERMINAL_LABEL,
  };
}

/** The largest message `browserControlResultSchema` takes. */
const MAX_MESSAGE_LENGTH = 500;

function failed(message: string): BrowserControlResult {
  return { status: "refused", reason: "failed", message: message.slice(0, MAX_MESSAGE_LENGTH) };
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
    control: { panelId, intent },
  });
  // Queued for a worktree not shown: its page loads already, and its panel waits for the user.
  if (opened === true) return;
  if (opened === false && getCenterApi()?.getPanel(panelId)) return;
  const pending = takeBrowserControlIntent(panelId);
  closeBrowserPage(panelId);
  if (pending || opened === undefined) {
    answer(server, data.requestId, failed("Loxel could not open the tab"));
  }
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

/** Whether panel `page`'s layout is the one shown, holding its panel. */
function shownPanelOf(page: BrowserPage) {
  if (getCenterApiLayoutKey() !== page.layoutKey) return undefined;
  return getCenterApi()?.getPanel(page.id);
}

/**
 * A controlled page's client asked for a new tab: open it next to the page's tab, in the
 * background, or queued in the page's worktree when that isn't shown.
 */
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
  const control: BrowserControlIntent = { kind: "tab", requestId };
  if (shownPanelOf(page)) {
    openBrowserTab(url, { sourcePanelId: page.id, incognito: page.incognito, control });
    return;
  }
  const worktree = layoutWorktree(page.layoutKey);
  if (!worktree) {
    log.warn("Cannot open a controlled tab in Home while it isn't shown", { requestId });
    return;
  }
  void openUrl(worktree.server, worktree.path, {
    url,
    focus: false,
    ...(page.incognito ? { incognito: true } : {}),
    control: { panelId: newBrowserPanelId(), intent: control },
  });
}

/**
 * A controlled page's client closed its tab: close it as its close button does, or, in a layout
 * not shown, close its page (its tab loads it again when shown).
 */
export function closeTabForControl(webContentsId: number): void {
  const page = pageOfWebContents(webContentsId);
  if (!page) return;
  const panel = shownPanelOf(page);
  if (panel) closeCenterTab(panel.api);
  else closeBrowserPage(page.id);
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
