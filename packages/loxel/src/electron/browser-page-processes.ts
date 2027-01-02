/**
 * Which processes the browser pages of every window run in, for the Resource Monitor. The server
 * measures the processes (docs/RESOURCE_MONITOR.md). Nothing runs here until a window asks.
 */
import { type WebContents, webContents } from "electron";

import { handleAppWindowInvoke, onAppWindowMessage } from "./app-windows";
import {
  type BrowserPagePlace,
  BrowserPagePlaceSchema,
  type BrowserPageProcesses,
} from "./browser-page-protocol";
import { isIncognitoSession } from "./browser-partition";
import { holdsDebugger } from "./guest-debugger";
import { hostedWebview } from "./hosted-webview";
import { BROWSER_PAGE_PLACE, BROWSER_PAGE_PROCESSES } from "./ipc-channels";

/** The tab of each page, as its window reported it. */
const places = new WeakMap<WebContents, BrowserPagePlace>();

/** The page's own process first, then those of frames from other sites. */
function processesOf(page: WebContents): number[] {
  const own = page.getOSProcessId();
  try {
    const frames = page.mainFrame.framesInSubtree.map((frame) => frame.osProcessId);
    return [...new Set([own, ...frames])];
  } catch {
    // Electron throws for a frame that is going away.
    return [own];
  }
}

function listBrowserPages(): BrowserPageProcesses[] {
  return webContents.getAllWebContents().flatMap((page): BrowserPageProcesses[] => {
    const place = places.get(page);
    if (!place || page.isDestroyed()) return [];
    const { worktreePath, windowId, panelId, faviconUrl } = place;
    const url = page.getURL();
    return [
      {
        webContentsId: page.id,
        worktreePath,
        pids: processesOf(page),
        isFrozen: holdsDebugger(page, "freeze"),
        // Nothing that identifies an incognito page leaves this process.
        tab: isIncognitoSession(page.session)
          ? null
          : {
              windowId,
              id: panelId,
              title: page.getTitle() || url,
              url,
              ...(faviconUrl === undefined ? {} : { faviconUrl }),
            },
      },
    ];
  });
}

export function installBrowserPageProcesses(): void {
  onAppWindowMessage(BROWSER_PAGE_PLACE, (event, id: unknown, place: unknown) => {
    const page = hostedWebview(event.sender, id);
    const parsed = BrowserPagePlaceSchema.safeParse(place);
    if (page && parsed.success) places.set(page, parsed.data);
  });
  handleAppWindowInvoke(BROWSER_PAGE_PROCESSES, listBrowserPages);
}
