/**
 * Takes what the Electron main process sends a window about browser control (see
 * `src/electron/browser-control.ts`): approval prompts and their withdrawals go to the panel whose
 * `<webview>` they are about, indicator changes to `store/browser-control.ts`, and the tabs a
 * controlled page's client opens or closes to `lib/browser-control.ts`.
 */
import { useCallback, useEffect } from "react";
import type { z } from "zod";

import { sendTo } from "@/api/client";
import type { ServerId } from "@/api/worktree-ref";
import {
  type BrowserControlPrompt,
  type BrowserControlPromptAnswer,
  browserControlCloseTabSchema,
  browserControlOpenTabSchema,
  browserControlPromptSchema,
  browserControlStateSchema,
  browserControlWithdrawnSchema,
} from "@/electron/browser-control-protocol";
import { closeTabForControl, openTabForControl } from "@/lib/browser-control";
import { frontendLog } from "@/lib/frontend-logger";
import { setBrowserControlState } from "@/store/browser-control";

import { createWebviewRouter, useWebviewRequests } from "./webview-messages";

const log = frontendLog.child("ui");

interface PanelListener {
  prompt: (prompt: BrowserControlPrompt) => void;
  withdraw: (id: number) => void;
}

const router = createWebviewRouter<PanelListener, BrowserControlPrompt>(
  (listener, prompt) => listener.prompt(prompt),
  20,
);
let listening = false;

/** Parse `value` with `schema`, or log it as malformed and return undefined. */
function parse<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  log.warn("Ignoring malformed browser control message", { error: parsed.error.message });
  return undefined;
}

/**
 * One window-wide subscription, kept for the window's lifetime and started when the first browser
 * panel mounts, before its webview loads a page. It also tells main this window shows the prompts.
 */
function listen(): void {
  if (listening || !window.electronAPI) return;
  listening = true;
  window.electronAPI.onBrowserControl({
    onPrompt: (value) => {
      const prompt = parse(browserControlPromptSchema, value);
      if (prompt) router.deliver(prompt.webContentsId, prompt);
    },
    onWithdrawn: (value) => {
      const withdrawn = parse(browserControlWithdrawnSchema, value);
      if (!withdrawn) return;
      const { id, webContentsId } = withdrawn;
      router.withdraw(webContentsId, (prompt) => prompt.id === id)?.withdraw(id);
    },
    onState: (value) => {
      const state = parse(browserControlStateSchema, value);
      if (state) setBrowserControlState(state);
    },
    onOpenTab: (value) => {
      const open = parse(browserControlOpenTabSchema, value);
      if (open) openTabForControl(open);
    },
    onCloseTab: (value) => {
      const close = parse(browserControlCloseTabSchema, value);
      if (close) closeTabForControl(close.webContentsId);
    },
  });
}

/**
 * The browser control prompts of the webview with this guest webContents id (null until it is
 * ready). `prompt` is the oldest open one, for the panel's approval bar, and `answer` replies to it.
 */
export function useBrowserControlPrompt(webContentsId: number | null): {
  prompt: BrowserControlPrompt | null;
  answer: (answer: BrowserControlPromptAnswer) => void;
} {
  const { requests, add, remove } = useWebviewRequests<BrowserControlPrompt>(webContentsId);

  useEffect(() => {
    listen();
    if (webContentsId === null) return;
    return router.subscribe(webContentsId, { prompt: add, withdraw: remove });
  }, [webContentsId, add, remove]);

  const prompt = requests[0] ?? null;
  const answer = useCallback(
    (reply: BrowserControlPromptAnswer) => {
      if (!prompt) return;
      window.electronAPI?.respondToBrowserControl({ id: prompt.id, answer: reply });
      remove(prompt.id);
    },
    [prompt, remove],
  );

  return { prompt, answer };
}

/**
 * Tell the user, through the notification center, about a prompt in a tab they aren't looking at:
 * an agent's tab usually opens in the background, and its request waits there. Clicking it shows
 * the tab, as with the page's own notifications (`ref` names no page notification, so the page gets
 * no click). A newer prompt of the tab replaces it (`tag`).
 */
export function notifyBrowserControlPrompt(
  server: ServerId,
  panelId: string,
  worktreePath: string | null,
  pageUrl: string,
  prompt: BrowserControlPrompt,
): void {
  const who = prompt.terminalLabel;
  sendTo(server, {
    type: "browser_notification_show",
    source: {
      kind: "browser",
      panelId,
      origin: URL.canParse(pageUrl) ? new URL(pageUrl).origin : `https://${prompt.siteLabel}`,
      ref: `browser-control-${prompt.id}`,
      worktreePath,
      tag: "browser-control",
    },
    title: `${who} wants to control a tab`,
    body: `On ${prompt.siteLabel}. Answer in the tab.`,
  });
}
