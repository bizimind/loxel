/**
 * Browser control requests (`loxel --control`) between the CLI, the server and the window that
 * asks the user. The CLI posts a request and polls for its answer; the server hands the request to
 * a window, which opens or finds the tab, has the Electron main process ask the user, and posts the
 * answer back. See docs/BROWSER_CONTROL_SPEC.md.
 */
import { z } from "zod";

import { isHttpUrl } from "../url-utils";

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

/** The longest refusal message a result carries. */
export const MAX_REFUSAL_MESSAGE = 500;

/** How a request ended, as the window reports it and the CLI reads it. */
export const browserControlResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("allowed"), endpoint: browserControlEndpointSchema }),
  z.object({
    status: z.literal("refused"),
    reason: browserControlRefusalSchema,
    message: z.string().max(MAX_REFUSAL_MESSAGE),
  }),
]);
export type BrowserControlResult = z.infer<typeof browserControlResultSchema>;

/** `GET /api/browser-control/<id>`: still waiting, or how it ended. */
export type BrowserControlStatus = { status: "pending" } | BrowserControlResult;

/** Longest `--tab` name, and `LOXEL_TERMINAL_ID`, a browser control request takes. */
const MAX_CONTROL_TAB = 200;
const MAX_CONTROL_TERMINAL_ID = 100;

/**
 * `POST /api/browser-control` body: a page to open in a new tab (`url`), or an open tab to ask for
 * (`tab`, matched as `--group` matches: its title, or a URL it shows). `wtPath`, `windowId`,
 * `placement`, `focus` and `incognito` are as for `POST /api/open`'s URLs; the server parses
 * `placement` itself. `terminalId` is the asking terminal's `LOXEL_TERMINAL_ID`, a hint the prompt
 * shows and the grant ends with.
 */
export const browserControlRequestBodySchema = z
  .object({
    url: z
      .string({ error: "Invalid URL — only http and https URLs are supported" })
      .refine(isHttpUrl, "Invalid URL — only http and https URLs are supported")
      .optional(),
    tab: z
      .string({ error: "tab must be a tab title or URL" })
      .min(1, "tab must be a tab title or URL")
      .max(MAX_CONTROL_TAB, `tab must be at most ${MAX_CONTROL_TAB} characters`)
      .optional(),
    wtPath: z.string({ error: "wtPath must be a string" }).optional(),
    windowId: z.string({ error: "windowId must be a string" }).optional(),
    placement: z.unknown().optional(),
    focus: z.boolean({ error: "focus must be a boolean" }).optional(),
    incognito: z.boolean({ error: "incognito must be a boolean" }).optional(),
    terminalId: z
      .string({
        error: `terminalId must be a string of at most ${MAX_CONTROL_TERMINAL_ID} characters`,
      })
      .max(
        MAX_CONTROL_TERMINAL_ID,
        `terminalId must be a string of at most ${MAX_CONTROL_TERMINAL_ID} characters`,
      )
      .optional(),
  })
  .refine(
    (body) => (body.url === undefined) !== (body.tab === undefined),
    "Give one of url or tab",
  );
export type BrowserControlRequestBody = z.infer<typeof browserControlRequestBodySchema>;

/** `POST /api/browser-control` reply. */
export interface BrowserControlRequestReply {
  requestId: string;
}

/** `GET /api/browser-control/terminal/<id>`: the endpoint of the terminal's latest grant. */
export const browserControlTerminalReplySchema = z.object({ endpoint: z.string() });
export type BrowserControlTerminalReply = z.infer<typeof browserControlTerminalReplySchema>;

/** `POST /api/browser-control/answer` body, from the window that asked. */
export const browserControlAnswerSchema = z.object({
  requestId: z.string().min(1).max(100),
  result: browserControlResultSchema,
});
export type BrowserControlAnswer = z.infer<typeof browserControlAnswerSchema>;

/** How long a request waits for the user before it is withdrawn and answered `timeout`. */
export const BROWSER_CONTROL_ANSWER_MS = 5 * 60_000;
