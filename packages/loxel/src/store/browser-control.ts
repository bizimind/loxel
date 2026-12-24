/**
 * Browser control in this window (see docs/BROWSER_CONTROL_SPEC.md): what new browser panels are
 * opened for, by panel id, and what each controlled tab's indicator shows, by its webview's guest
 * webContents id. Main owns the grants; this only mirrors what the window needs to show them.
 */
import { create } from "zustand";

import type { ServerId } from "@/api/worktree-ref";
import type {
  BrowserControlState,
  BrowserControlTabOpened,
} from "@/electron/browser-control-protocol";

/**
 * Why a new browser panel's page loads at once, even in the background, and what its panel does
 * once its webview is ready: ask the user to grant a `loxel --browser-use` request of `server`, or
 * tell main about a tab a controlled page (`openerWebContentsId`) or its client (`requestId`)
 * opened.
 */
export type BrowserControlIntent =
  | { kind: "ask"; server: ServerId; requestId: string; terminalId?: string }
  | ({ kind: "tab" } & Omit<BrowserControlTabOpened, "webContentsId">);

/** What a controlled tab's indicator shows. */
export type BrowserControl = NonNullable<BrowserControlState["control"]>;

interface BrowserControlStoreState {
  /** The intents of panels whose webview isn't ready yet, by panel id. */
  intents: Readonly<Record<string, BrowserControlIntent>>;
  /** The controlled tabs, by their webview's guest webContents id. */
  controls: Readonly<Record<number, BrowserControl>>;
}

const useBrowserControlStore = create<BrowserControlStoreState>()(() => ({
  intents: {},
  controls: {},
}));

/** Panel `id` opens for `intent`. */
export function setBrowserControlIntent(id: string, intent: BrowserControlIntent): void {
  const { intents } = useBrowserControlStore.getState();
  useBrowserControlStore.setState({ intents: { ...intents, [id]: intent } });
}

/** Whether panel `id` has an intent its panel hasn't taken yet. */
export function hasBrowserControlIntent(id: string): boolean {
  return id in useBrowserControlStore.getState().intents;
}

/** Panel `id`'s intent, until its panel takes it. */
export function useBrowserControlIntent(id: string): BrowserControlIntent | undefined {
  return useBrowserControlStore((state) => state.intents[id]);
}

/** Remove and return panel `id`'s intent, for its panel to act on once. */
export function takeBrowserControlIntent(id: string): BrowserControlIntent | undefined {
  const { intents } = useBrowserControlStore.getState();
  const intent = intents[id];
  if (!intent) return undefined;
  const { [id]: _taken, ...rest } = intents;
  useBrowserControlStore.setState({ intents: rest });
  return intent;
}

const droppedListeners = new Set<(id: string, intent: BrowserControlIntent) => void>();

/** Call `listener` for each intent dropped because its panel closed before taking it. */
export function onBrowserControlIntentDropped(
  listener: (id: string, intent: BrowserControlIntent) => void,
): () => void {
  droppedListeners.add(listener);
  return () => droppedListeners.delete(listener);
}

/** Panel `id` closed: drop its intent, which its listeners answer for. */
export function dropBrowserControlIntent(id: string): void {
  const intent = takeBrowserControlIntent(id);
  if (!intent) return;
  for (const listener of droppedListeners) listener(id, intent);
}

/** Record what main says webview `webContentsId`'s indicator shows. */
export function setBrowserControlState({ webContentsId, control }: BrowserControlState): void {
  const { controls } = useBrowserControlStore.getState();
  if (control === null) {
    if (!(webContentsId in controls)) return;
    const { [webContentsId]: _ended, ...rest } = controls;
    useBrowserControlStore.setState({ controls: rest });
    return;
  }
  useBrowserControlStore.setState({ controls: { ...controls, [webContentsId]: control } });
}

/** What webview `webContentsId`'s indicator shows, or null while it isn't controlled. */
export function useBrowserControl(webContentsId: number | null): BrowserControl | null {
  return useBrowserControlStore((state) =>
    webContentsId === null ? null : (state.controls[webContentsId] ?? null),
  );
}

/** Whether webview `webContentsId` is controlled, read outside React. */
export function isWebContentsControlled(webContentsId: number | null): boolean {
  return webContentsId !== null && webContentsId in useBrowserControlStore.getState().controls;
}

/** Whether this window shows any controlled tab, read outside React. */
export function hasControlledTabs(): boolean {
  return Object.keys(useBrowserControlStore.getState().controls).length > 0;
}

/**
 * Whether panel `id`'s page must keep running in the background: it waits to act on an intent, or
 * it is controlled (a frozen or unloaded page stops answering its client).
 */
export function isBrowserPageControlled(id: string, webContentsId: number | null): boolean {
  return hasBrowserControlIntent(id) || isWebContentsControlled(webContentsId);
}

/** Forget every intent and control: for tests. */
export function resetBrowserControlStore(): void {
  useBrowserControlStore.setState({ intents: {}, controls: {} });
}
