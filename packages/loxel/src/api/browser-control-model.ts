/**
 * Browser control requests (`loxel --control`) between the CLI, the server and the window that
 * asks the user. The CLI posts a request and polls for its answer; the server hands the request to
 * a window, which opens or finds the tab, has the Electron main process ask the user, and posts the
 * answer back. See docs/BROWSER_CONTROL_SPEC.md.
 */
import { z } from "zod";

/** Where a granted endpoint is reached: the same token over HTTP discovery and the WebSocket. */
export const browserControlEndpointSchema = z.object({
  /** `http://127.0.0.1:<port>/<token>/`, for clients that discover the WebSocket themselves. */
  http: z.string(),
  /** `ws://127.0.0.1:<port>/<token>/devtools/browser/<id>`. */
  ws: z.string(),
});
export type BrowserControlEndpoint = z.infer<typeof browserControlEndpointSchema>;

/**
 * Why a request ended without a grant: the user declined, nobody answered in time, another
 * terminal holds the tab, or it could not be asked (no such tab, the tab closed, no desktop app).
 */
export const browserControlRefusalSchema = z.enum(["denied", "timeout", "held", "failed"]);
export type BrowserControlRefusal = z.infer<typeof browserControlRefusalSchema>;

/** How a request ended, as the window reports it and the CLI reads it. */
export const browserControlResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("allowed"), endpoint: browserControlEndpointSchema }),
  z.object({
    status: z.literal("refused"),
    reason: browserControlRefusalSchema,
    message: z.string().max(500),
  }),
]);
export type BrowserControlResult = z.infer<typeof browserControlResultSchema>;

/** `GET /api/browser-control/<id>`: still waiting, or how it ended. */
export type BrowserControlStatus = { status: "pending" } | BrowserControlResult;

/**
 * `POST /api/browser-control` body: a page to open in a new tab (`url`), or an open tab to ask for
 * (`tab`, matched as `--group` matches: its title, or a URL it shows). `wtPath`, `windowId`,
 * `placement`, `focus` and `incognito` are as for `POST /api/open`'s URLs. `terminalId` is the
 * asking terminal's `LOXEL_TERMINAL_ID`, a hint the prompt shows and the grant ends with.
 */
export interface BrowserControlRequestBody {
  url?: string;
  tab?: string;
  wtPath?: string;
  windowId?: string;
  placement?: unknown;
  focus?: boolean;
  incognito?: boolean;
  terminalId?: string;
}

/** `POST /api/browser-control` reply. */
export interface BrowserControlRequestReply {
  requestId: string;
}

/** `POST /api/browser-control/answer` body, from the window that asked. */
export const browserControlAnswerSchema = z.object({
  requestId: z.string().min(1).max(100),
  result: browserControlResultSchema,
});
export type BrowserControlAnswer = z.infer<typeof browserControlAnswerSchema>;

/** How long a request waits for the user before it is withdrawn and answered `timeout`. */
export const BROWSER_CONTROL_ANSWER_MS = 5 * 60_000;
