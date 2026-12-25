/**
 * Links to a worktree or tab open in Loxel (`loxel-link.ts`) that macOS hands to the app, clicked in
 * another app. A window follows them as it does those of browser panel pages, except that raising
 * Loxel puts the user, who may be typing, in front of whatever had focus in the window, often a
 * terminal. So from the moment a link arrives until the window has dropped its focus, the keys
 * typed in it and its pages are discarded here, which no message to its renderer is quick enough to
 * do.
 *
 * macOS raises Loxel for any `loxel:` URL, so one that is no link (null here) takes the focus away
 * too, and does nothing else.
 */
import type { WebContents } from "electron";

import type { LoxelLink } from "../loxel-link";
import { onAppWindowMessage } from "./app-windows";
import { isDispatchingControlInput } from "./control-input";
import { OS_LOXEL_LINK, OS_LOXEL_LINK_LISTEN, OS_LOXEL_LINK_TAKEN } from "./ipc-channels";

/** The last link each window has yet to take: a later one replaces it. */
const waiting = new WeakMap<WebContents, LoxelLink | null>();
/** The windows whose page is up and follows links; one still loading gets its link once it is. */
const listening = new WeakSet<WebContents>();

/** Show what `link` names in the window of `contents`, now or once its page is up. */
export function showLinkFromOS(contents: WebContents, link: LoxelLink | null): void {
  waiting.set(contents, link);
  if (listening.has(contents)) contents.send(OS_LOXEL_LINK, link);
}

/** Attach to every webContents (from `web-contents-created`), before other key handling. */
export function trackOSLoxelLinks(contents: WebContents): void {
  // Reloaded or crashed: the window's next page says when it listens.
  const stopListening = () => listening.delete(contents);
  contents.on("did-navigate", stopListening);
  contents.on("render-process-gone", stopListening);
  contents.on("before-input-event", (event, input) => {
    const window = contents.hostWebContents ?? contents;
    // A window still loading has nothing to type in, and must keep its shortcuts if it never loads.
    if (!waiting.has(window) || !listening.has(window)) return;
    // A browser control client's keys are its page's, not the user's.
    if (input.type === "keyDown" && !isDispatchingControlInput(contents)) event.preventDefault();
  });
}

export function installOSLoxelLinks(): void {
  onAppWindowMessage(OS_LOXEL_LINK_LISTEN, ({ sender }) => {
    listening.add(sender);
    const link = waiting.get(sender);
    if (link !== undefined) sender.send(OS_LOXEL_LINK, link);
  });
  onAppWindowMessage(OS_LOXEL_LINK_TAKEN, ({ sender }) => {
    waiting.delete(sender);
  });
}
