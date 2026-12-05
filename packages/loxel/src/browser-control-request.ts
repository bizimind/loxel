/**
 * `loxel --control` and `loxel browser open`: ask the server for control of a tab, then poll until
 * the user answers in Loxel. The server relays the request to one window and keeps the answer for
 * this to read. `loxel browser <command>`: find the terminal's grant endpoint on the server, and
 * send the command to it. See docs/BROWSER_CONTROL_SPEC.md.
 */
import { z } from "zod";

import {
  BROWSER_CONTROL_ANSWER_MS,
  type BrowserControlRequestBody,
  type BrowserControlResult,
  type BrowserControlStatus,
  browserControlResultSchema,
  browserControlTerminalReplySchema,
} from "./api/browser-control-model";
import {
  BROWSER_USE_PATH,
  type BrowserUseReply,
  type BrowserUseRequest,
  browserUseReplySchema,
} from "./api/browser-use-model";
import { WINDOW_WAIT_MS, postForWindow, replyError } from "./open-request";
import { isHttpUrl } from "./url-utils";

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
 * The HTTP endpoint of the latest grant of the terminal `terminalId`, from the server at
 * `serverUrl`; null when the terminal holds none.
 */
export async function terminalBrowserEndpoint(
  serverUrl: string,
  terminalId: string,
  unix?: string,
): Promise<string | null> {
  const url = `${serverUrl}/api/browser-control/terminal/${encodeURIComponent(terminalId)}`;
  let res: Response;
  try {
    res = await fetch(url, unix ? { unix } : {});
  } catch (err) {
    throw new Error(`Cannot reach Loxel at ${unix ?? new URL(url).origin}`, { cause: err });
  }
  if (res.status === 404) return null;
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(replyError(res, data));
  const reply = browserControlTerminalReplySchema.safeParse(data);
  if (!reply.success) throw new Error("Loxel sent an invalid reply for the terminal's browser tab");
  return reply.data.endpoint;
}

/**
 * How a `loxel browser` command ended: its reply, the error the endpoint gave (`failed`), or
 * `ended` when the grant is gone.
 */
export type BrowserCommandResult =
  | { status: "done"; reply: BrowserUseReply }
  | { status: "failed"; message: string }
  | { status: "ended" };

/** Send `request` to the grant's HTTP `endpoint` (`http://127.0.0.1:<port>/<token>/`). */
export async function sendBrowserCommand(
  endpoint: string,
  request: BrowserUseRequest,
): Promise<BrowserCommandResult> {
  if (!isHttpUrl(endpoint)) {
    throw new Error("The browser endpoint must be the http:// endpoint `loxel --control` prints");
  }
  const base = endpoint.endsWith("/") ? endpoint : `${endpoint}/`;
  let res: Response;
  try {
    res = await fetch(new URL(BROWSER_USE_PATH, base), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(request),
    });
  } catch (err) {
    // The endpoint runs while any grant does: nothing listening means this one is gone.
    if (isConnectionRefused(err)) return { status: "ended" };
    throw new Error("Lost contact with the browser tab's endpoint", { cause: err });
  }
  // An unknown or ended token is a 404.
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
