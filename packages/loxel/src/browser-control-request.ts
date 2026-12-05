/**
 * `loxel --browser-use`: ask the server for control of a tab, then poll until the user answers in
 * Loxel. The server relays the request to one window and keeps the answer for this to read.
 * `loxel browser-use <page> <command>`: send the command to the address the page id names. See
 * docs/BROWSER_CONTROL_SPEC.md.
 */
import { z } from "zod";

import {
  BROWSER_CONTROL_ANSWER_MS,
  type BrowserControlRequestBody,
  type BrowserControlResult,
  type BrowserControlStatus,
  browserControlResultSchema,
} from "./api/browser-control-model";
import { type PageAddress, pageCommandUrl } from "./api/browser-page-id";
import {
  type BrowserUseReply,
  type BrowserUseRequest,
  browserUseReplySchema,
} from "./api/browser-use-model";
import { WINDOW_WAIT_MS, postForWindow, replyError } from "./open-request";

const POLL_INTERVAL_MS = 500;
/** The server answers `timeout` a minute after the window withdraws its bar; this is a backstop. */
const GIVE_UP_MS = BROWSER_CONTROL_ANSWER_MS + 60_000;

const requestReplySchema = z.object({ requestId: z.string().min(1) });
const statusSchema: z.ZodType<BrowserControlStatus> = z.union([
  z.object({ status: z.literal("pending") }),
  browserControlResultSchema,
]);

interface RequestBrowserControlOptions {
  /** The Unix socket to send the requests over (the `loxel` CLI's). */
  unix?: string;
  /** Called once when no window has connected yet and the request starts waiting for one. */
  onWaiting?: () => void;
  /** Called once a window has the request, while it waits for the user's answer. */
  onAsked?: () => void;
  windowWaitMs?: number;
  pollIntervalMs?: number;
  giveUpMs?: number;
}

/**
 * Ask the server at `serverUrl` for control of a tab and resolve to how the request ended. The
 * request waits for a window as `loxel <url>` does (but never in the open inbox), and throws when
 * none comes, the server refuses it, or the server loses it while it waits.
 */
export async function requestBrowserControl(
  serverUrl: string,
  body: BrowserControlRequestBody,
  {
    unix,
    onWaiting,
    onAsked,
    windowWaitMs = WINDOW_WAIT_MS,
    pollIntervalMs = POLL_INTERVAL_MS,
    giveUpMs = GIVE_UP_MS,
  }: RequestBrowserControlOptions = {},
): Promise<BrowserControlResult> {
  const res = await postForWindow(`${serverUrl}/api/browser-control`, () => body, {
    onWaiting,
    windowWaitMs,
    unix,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(replyError(res, data));
  const reply = requestReplySchema.safeParse(data);
  if (!reply.success) throw new Error("Loxel sent an invalid reply to the control request");
  onAsked?.();

  const statusUrl = `${serverUrl}/api/browser-control/${encodeURIComponent(reply.data.requestId)}`;
  const start = Date.now();
  while (Date.now() - start < giveUpMs) {
    const status = await readStatus(statusUrl, unix);
    if (status.status !== "pending") return status;
    await new Promise((resolve) => {
      setTimeout(resolve, pollIntervalMs);
    });
  }
  return { status: "refused", reason: "timeout", message: "Nobody answered in Loxel in time" };
}

async function readStatus(url: string, unix: string | undefined): Promise<BrowserControlStatus> {
  let res: Response;
  try {
    res = await fetch(url, unix ? { unix } : {});
  } catch (err) {
    throw new Error("Lost contact with Loxel while waiting for the answer; ask again", {
      cause: err,
    });
  }
  const data: unknown = await res.json().catch(() => null);
  // The server keeps requests in memory: one that restarted no longer knows this one.
  if (res.status === 404) {
    throw new Error("Loxel lost the control request (it may have restarted); ask again");
  }
  if (!res.ok) throw new Error(replyError(res, data));
  const status = statusSchema.safeParse(data);
  if (!status.success) throw new Error("Loxel sent an invalid answer to the control request");
  return status.data;
}

/**
 * How a `loxel browser-use` command ended: its reply, the error the page gave (`failed`), or
 * `ended` when the page is no longer controlled.
 */
export type BrowserCommandResult =
  | { status: "done"; reply: BrowserUseReply }
  | { status: "failed"; message: string }
  | { status: "ended" };

/** Send `request` to the controlled page at `page`. */
export async function sendBrowserCommand(
  page: PageAddress,
  request: BrowserUseRequest,
): Promise<BrowserCommandResult> {
  let res: Response;
  try {
    res = await fetch(pageCommandUrl(page), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch (err) {
    // Loxel listens while it controls any page: nothing listening means this one is gone too.
    if (isConnectionRefused(err)) return { status: "ended" };
    throw new Error("Lost contact with Loxel's browser control", { cause: err });
  }
  // A page no longer controlled, or a secret Loxel never gave, is a 404.
  if (res.status === 404) return { status: "ended" };
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) return { status: "failed", message: replyError(res, data) };
  const reply = browserUseReplySchema.safeParse(data);
  if (!reply.success) throw new Error("Loxel sent an invalid reply to the browser command");
  return { status: "done", reply: reply.data };
}

function isConnectionRefused(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ECONNREFUSED";
}
