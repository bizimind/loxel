/**
 * Keys a browser control client sends a page (`Input.dispatchKeyEvent` and the like) reach the page
 * only: they never count as keys the user typed in the panel, so they can't trigger Loxel's own
 * shortcuts (`webview-keystrokes.ts`). Chromium routes them through the same input path as real
 * keys, so main marks the page while it dispatches one.
 */
import type { WebContents } from "electron";

const dispatching = new WeakMap<WebContents, number>();

/** Run `send` with `guest` marked as receiving a client's input. */
export async function dispatchingControlInput<T>(
  guest: WebContents,
  send: () => Promise<T>,
): Promise<T> {
  dispatching.set(guest, (dispatching.get(guest) ?? 0) + 1);
  try {
    return await send();
  } finally {
    const left = (dispatching.get(guest) ?? 1) - 1;
    if (left > 0) dispatching.set(guest, left);
    else dispatching.delete(guest);
  }
}

/** Whether `guest` is receiving a browser control client's input right now. */
export function isDispatchingControlInput(guest: WebContents): boolean {
  return dispatching.has(guest);
}
