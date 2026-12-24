/**
 * The browser control endpoint: one HTTP and WebSocket server on a random loopback port, shared by
 * every controlled page. Each page has a secret (its page id's credential, `browser-page-id.ts`),
 * which every URL under `/page/<secret>/` carries, or a request sends as `Authorization: Bearer`.
 * Under it: `command` takes `loxel browser-use` commands, `json/version` and `json/list` answer as
 * Chromium's do, listing the page and the pages it opened (its scope), and two WebSockets serve CDP
 * clients: `devtools/browser/<id>` sees the scope, `devtools/page/<id>` the page alone. Requests from
 * web pages (with an `Origin`) and to a non-loopback `Host` are refused, as Chrome's debugging port
 * does. See docs/BROWSER_CONTROL_SPEC.md#shape.
 */
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { Duplex } from "node:stream";

import { wsServer as WebSocketServer } from "playwright-core/lib/utilsBundle";

import { PAGE_COMMAND_PATH, pagePath, parsePagePath } from "../api/browser-page-id";
import type { BrowserUseReply } from "../api/browser-use-model";

/**
 * How a `loxel browser-use` command ended: the reply, or the failure worded for the client (never a
 * raw error, which could carry a stack or internal detail).
 */
export type BrowserUseOutcome = { ok: true; reply: BrowserUseReply } | { ok: false; error: string };

/** What a CDP client sees: the page and the pages it opened, or the page alone. */
export type ClientView = "scope" | "page";

/** A client's connection, as the page's grant takes it. */
export interface ClientSocket {
  send: (data: string) => void;
  close: () => void;
}

/** What the endpoint needs from a controlled page. */
export interface EndpointPage {
  /** The id in the WebSockets' paths. */
  browserId: string;
  version: () => Record<string, unknown>;
  /** `json/list` entries for the scope's tabs that aren't paused. */
  list: () => { id: string; title: string; url: string }[];
  /** Run a `loxel browser-use` command (the request body, unparsed). */
  command: (request: unknown) => Promise<BrowserUseOutcome>;
  /**
   * Whether a client of `view` may connect: one client per tab, so not while another has one of
   * the tabs it would see. A refusal is reported to the user.
   */
  admits: (view: ClientView) => boolean;
  /** Take a client connection of `view`: its messages and its end. */
  connect: (
    view: ClientView,
    socket: ClientSocket,
  ) => { message: (data: string) => void; closed: () => void };
}

/** A page's URLs: HTTP discovery, and the WebSockets of its scope and of the page alone. */
export interface PageUrls {
  http: string;
  ws: string;
  pageWs: string;
}

export interface ControlEndpoint {
  port: number;
  urls: (secret: string, page: EndpointPage) => PageUrls;
  close: () => void;
}

const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;
const MAX_COMMAND_BYTES = 1024 * 1024;

/** A request's body as JSON, or undefined if it is too large or not JSON. */
async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buffer.length;
    if (size > MAX_COMMAND_BYTES) return undefined;
    chunks.push(buffer);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * The page secret a request carries, from its `Authorization: Bearer` header or else its
 * `/page/<secret>/` prefix, the path after it, and whether it came in the header (whose clients get
 * URLs without it).
 */
function parseRequest(req: IncomingMessage): {
  secret: string | null;
  path: string;
  inHeader: boolean;
} {
  const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
  const auth = req.headers.authorization;
  const bearer = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const prefixed = parsePagePath(pathname);
  if (bearer) {
    const path = prefixed?.secret === bearer ? prefixed.rest : pathname;
    return { secret: bearer, path, inHeader: true };
  }
  return { secret: prefixed?.secret ?? null, path: prefixed?.rest ?? "/", inHeader: false };
}

/** Only loopback names reach the endpoint (a page on another name that resolves here can't). */
function hostAllowed(req: IncomingMessage, port: number): boolean {
  const host = req.headers.host;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

/** Start the endpoint; `pageFor` looks a page secret up. */
export async function startControlEndpoint(
  pageFor: (secret: string) => EndpointPage | undefined,
): Promise<ControlEndpoint> {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  let port = 0;

  const admitted = (req: IncomingMessage): EndpointPage | undefined => {
    if (!hostAllowed(req, port) || req.headers.origin !== undefined) return undefined;
    const { secret } = parseRequest(req);
    return secret ? pageFor(secret) : undefined;
  };

  const urlsFor = (secret: string, page: EndpointPage): PageUrls => ({
    http: `http://127.0.0.1:${port}${pagePath(secret)}`,
    ws: `ws://127.0.0.1:${port}${pagePath(secret, `devtools/browser/${page.browserId}`)}`,
    pageWs: `ws://127.0.0.1:${port}${pagePath(secret, `devtools/page/${page.browserId}`)}`,
  });

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const page = admitted(req);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=UTF-8" });
      res.end(JSON.stringify(body));
    };
    if (!page) return json(404, { error: "Not found" });
    const { secret, path, inHeader } = parseRequest(req);
    const route = path.replace(/\/+$/, "");
    if (req.method === "POST" && route === `/${PAGE_COMMAND_PATH}`) {
      void readJson(req).then(async (body) => {
        if (body === undefined) return json(400, { error: "Expected a JSON command" });
        const outcome = await page.command(body);
        if (outcome.ok) json(200, outcome.reply);
        else json(400, { error: outcome.error });
      });
      return;
    }
    if (req.method !== "GET") return json(404, { error: "Not found" });
    if (route === "/json/version") {
      const ws = inHeader
        ? `ws://127.0.0.1:${port}/devtools/browser/${page.browserId}`
        : urlsFor(secret ?? "", page).ws;
      const { product, protocolVersion, userAgent, jsVersion } = page.version();
      return json(200, {
        Browser: product,
        "Protocol-Version": protocolVersion,
        "User-Agent": userAgent,
        "V8-Version": jsVersion,
        webSocketDebuggerUrl: ws,
      });
    }
    if (route === "/json/list" || route === "/json") {
      return json(
        200,
        page
          .list()
          .map((tab) => ({
            description: "",
            id: tab.id,
            title: tab.title,
            type: "page",
            url: tab.url,
          })),
      );
    }
    return json(404, { error: "Not found" });
  });

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const page = admitted(req);
    const { path } = parseRequest(req);
    const view: ClientView | null = !page
      ? null
      : path === `/devtools/browser/${page.browserId}`
        ? "scope"
        : path === `/devtools/page/${page.browserId}`
          ? "page"
          : null;
    if (!page || !view) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if (!page.admits(view)) {
      socket.end(
        "HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nAnother client controls one of these pages",
      );
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const client = page.connect(view, {
        send: (data) => {
          if (ws.readyState === ws.OPEN) ws.send(data);
        },
        close: () => ws.close(1000),
      });
      ws.on("message", (data, isBinary) => {
        if (!isBinary) client.message(data.toString());
      });
      ws.on("close", () => client.closed());
      ws.on("error", () => ws.terminate());
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  port = typeof address === "object" && address ? address.port : 0;

  return {
    port,
    urls: urlsFor,
    close: () => {
      for (const ws of sockets.clients) ws.terminate();
      server.close();
    },
  };
}
