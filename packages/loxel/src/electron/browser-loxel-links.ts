/**
 * Links in browser panel pages to a worktree or tab open in Loxel (`loxel-link.ts`), followed in the
 * window showing the page.
 *
 * They reach main two ways, since neither sees them all. The webview preload takes clicks on them
 * in any frame it runs in, which Chromium may never turn into a navigation: a page's `frame-src`
 * policy blocks those of its frames, and a sandbox those that open a new window. Navigations a
 * script starts, and those of `about:blank` frames, which run no preload, arrive as
 * `will-frame-navigate`, which names the frame that started them. Both are always cancelled,
 * whatever comes of the link, and a click counts once (`user-activation.ts`).
 *
 * Clicks are tracked for the whole page, so a navigation another site's frame starts also needs one
 * in that frame, or an ad could use a click made beside it. Its preload answers that, so such a
 * frame without a preload (sandboxed with no scripts) can't follow links.
 *
 * The site asking is the frame's own, embedded or not, and the user allows it once, as for links to
 * other apps, with which the answer is saved (under the scheme `loxel`). A page with no origin (a
 * sandboxed frame, a local file) has nothing an answer can be saved under, so it asks each time.
 *
 * The page is told nothing: not whether it was allowed, nor whether the worktree or tab exists.
 */
import { type WebContents, type WebFrameMain, ipcMain } from "electron";

import { LOXEL_SCHEME, parseLoxelLink } from "../loxel-link";
import { isHttpUrl, isSameOrigin } from "../url-utils";
import { schemeOf } from "./browser-external-apps";
import { askSiteAccess, siteAccessLoaded } from "./browser-site-access";
import { LOXEL_LINK_CLICKED, LOXEL_LINK_CONFIRM, LOXEL_LINK_FOLLOW } from "./ipc-channels";
import type { SiteAccess } from "./site-permission-protocol";
import { userActivationOf } from "./user-activation";
import { webviewSenderFrame } from "./webview-sender";

/** What the prompt calls a frame with no origin: by its file, or the closest page with a host. */
function describeOpaque(frame: WebFrameMain): string | null {
  for (let at: WebFrameMain | null = frame; at; at = at.parent) {
    if (!URL.canParse(at.url)) continue;
    const { protocol, host, pathname } = new URL(at.url);
    if (protocol === "file:") return `The file ${pathname.slice(pathname.lastIndexOf("/") + 1)}`;
    if (isHttpUrl(at.url)) return `A sandboxed page on ${host}`;
  }
  return null;
}

/** What following a link asks the user for `frame`, or null when nothing can name the frame. */
function accessFor(frame: WebFrameMain): SiteAccess | null {
  if (isHttpUrl(frame.origin)) return { kind: "loxel-link", origin: frame.origin, opaque: null };
  const opaque = describeOpaque(frame);
  return opaque === null ? null : { kind: "loxel-link", origin: "null", opaque };
}

async function follow(contents: WebContents, frame: WebFrameMain, url: string): Promise<void> {
  const link = parseLoxelLink(url);
  if (!link) {
    console.warn("[browser-loxel-links] Refused a loxel: link of an unknown form");
    return;
  }
  const activation = userActivationOf(contents);
  if (!activation?.isActive()) return;
  activation.consume();
  // Read before any wait: the frame may go away.
  const access = accessFor(frame);
  if (!access) return;
  await siteAccessLoaded();
  if (contents.isDestroyed() || !(await askSiteAccess(contents, access))) return;
  const host = contents.isDestroyed() ? null : contents.hostWebContents;
  if (host && !host.isDestroyed()) host.send(LOXEL_LINK_FOLLOW, link);
}

function followInBackground(contents: WebContents, frame: WebFrameMain, url: string): void {
  follow(contents, frame, url).catch((error: unknown) => {
    console.error("[browser-loxel-links] Refused a link after an error", error);
  });
}

/** Attach to every webview's webContents (from `web-contents-created`). */
export function handleWebviewLoxelLinks(contents: WebContents): void {
  if (contents.getType() !== "webview") return;
  contents.on("will-frame-navigate", (details) => {
    if (schemeOf(details.url) !== LOXEL_SCHEME) return;
    details.preventDefault();
    // The frame that started it, not the one it would navigate (`target="_top"`).
    const { initiator, url } = details;
    if (!initiator) return;
    // The page's own frames share its activation, as in Chromium.
    const ownFrame =
      initiator === contents.mainFrame || isSameOrigin(initiator.origin, contents.mainFrame.origin);
    if (ownFrame) followInBackground(contents, initiator, url);
    else initiator.send(LOXEL_LINK_CONFIRM, url);
  });
}

/** Take the clicks, and the confirmed navigations, the webview preload reports. */
export function installLoxelLinks(): void {
  ipcMain.on(LOXEL_LINK_CLICKED, (event, url: unknown) => {
    const frame = webviewSenderFrame(event);
    if (frame && typeof url === "string") followInBackground(event.sender, frame, url);
  });
}
