/**
 * Electron allows one DevTools protocol attachment per webContents (`webContents.debugger`), and
 * two features use it on browser panel pages: freezing idle background pages
 * (`browser-page-lifecycle.ts`) and browser control (`browser-control.ts`). This module shares the
 * attachment between them: it attaches for the first user and detaches once none is left.
 */
import type { WebContents } from "electron";

export type DebuggerUser = "freeze" | "control";

const users = new WeakMap<WebContents, Set<DebuggerUser>>();
/** Guests whose debugger this module is detaching: Electron emits `detach` for those too. */
const detaching = new WeakSet<WebContents>();

function detach(guest: WebContents): void {
  detaching.add(guest);
  try {
    guest.debugger.detach();
  } finally {
    detaching.delete(guest);
  }
}

/**
 * Whether the guest's debugger is being detached here (a release or a reset), which Electron
 * reports with the same synchronous `detach` event as one Chromium forces (a crashed renderer).
 */
export function detachingDebugger(guest: WebContents): boolean {
  return detaching.has(guest);
}

/** Attach the guest's debugger for `user`, if it isn't attached already. */
export function acquireDebugger(guest: WebContents, user: DebuggerUser): void {
  const held = users.get(guest) ?? new Set<DebuggerUser>();
  users.set(guest, held);
  if (!guest.debugger.isAttached()) guest.debugger.attach("1.3");
  held.add(user);
}

/** `user` is done with the guest's debugger: detach it if no other user holds it. */
export function releaseDebugger(guest: WebContents, user: DebuggerUser): void {
  const held = users.get(guest);
  held?.delete(user);
  if (held && held.size > 0) return;
  users.delete(guest);
  if (!guest.isDestroyed() && guest.debugger.isAttached()) detach(guest);
}

/** Whether `user` holds the guest's debugger. */
export function holdsDebugger(guest: WebContents, user: DebuggerUser): boolean {
  return users.get(guest)?.has(user) ?? false;
}

/**
 * Detach the guest's debugger and attach it again, for its current users. Everything a protocol
 * client set on the page (enabled domains, scripts to evaluate on new documents, bindings,
 * request interception, overrides) goes with the old attachment.
 */
export function resetDebugger(guest: WebContents): void {
  if (guest.isDestroyed() || !users.get(guest)?.size) return;
  if (guest.debugger.isAttached()) detach(guest);
  guest.debugger.attach("1.3");
}
