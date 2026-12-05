/**
 * The browser control endpoint: one HTTP and WebSocket server on a random loopback port, shared by
 * every grant. Each grant's secret token is part of its URLs (or sent as `Authorization: Bearer`).
 * `json/version` and `json/list` answer as Chromium's do, listing only the grant's tabs; the
 * browser WebSocket carries the grant's one client connection. Requests from web pages (with an
 * `Origin`) and to a non-loopback `Host` are refused, as Chrome's debugging port does. See
 * docs/BROWSER_CONTROL_SPEC.md#shape.
 */
import { type IncomingMessage, type Server, type ServerResponse, createServer } from "node:http";
import type { Duplex } from "node:stream";

import { wsServer as WebSocketServer } from "playwright-core/lib/utilsBundle";

import { BROWSER_USE_PATH, type BrowserUseReply } from "../api/browser-use-model";

/**
 * How a `loxel browser` command ended: the reply, or the failure worded for the client (never a
 * raw error, which could carry a stack or internal detail).
 */
export type BrowserUseOutcome = { ok: true; reply: BrowserUseReply } | { ok: false; error: string };

/** What the endpoint needs from a grant. */
export interface EndpointGrant {
  /** The id in the browser WebSocket's path. */
  browserId: string;
  version: () => Record<string, unknown>;
  /** `json/list` entries for the grant's visible tabs. */
  list: () => { id: string; title: string; url: string }[];
  /** Whether a client is connected now; a second one is refused. */
  connected: () => boolean;
  /** A second client was turned away. */
  refused: () => void;
  /** Run a `loxel browser` command (the request body, unparsed). */
  command: (request: unknown) => Promise<BrowserUseOutcome>;
  /** Take a client connection: its messages and its end. */
  connect: (socket: { send: (data: string) => void; close: () => void }) => {
    message: (data: string) => void;
    closed: () => void;
  };
}

export interface ControlEndpoint {
  port: number;
  /** The grant's URLs: HTTP discovery and the browser WebSocket. */
  urls: (token: string, grant: EndpointGrant) => { http: string; ws: string };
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
 * The token a request carries, from its `Authorization: Bearer` header or else its path prefix,
 * the path after it, and whether it came in the header (whose clients get URLs without it).
 */
function parseRequest(req: IncomingMessage): {
  token: string | null;
  path: string;
  inHeader: boolean;
} {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const auth = req.headers.authorization;
  const bearer = typeof auth === "string" && auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const [, first = "", ...rest] = url.pathname.split("/");
  const afterPrefix = `/${rest.join("/")}`;
  if (bearer)
    return { token: bearer, path: first === bearer ? afterPrefix : url.pathname, inHeader: true };
  return { token: first || null, path: afterPrefix, inHeader: false };
}

/** Only loopback names reach the endpoint (a page on another name that resolves here can't). */
function hostAllowed(req: IncomingMessage, port: number): boolean {
  const host = req.headers.host;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
}

/** Start the endpoint; `grantFor` looks a token up. */
export async function startControlEndpoint(
  grantFor: (token: string) => EndpointGrant | undefined,
): Promise<ControlEndpoint> {
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  let port = 0;

  const admitted = (req: IncomingMessage): EndpointGrant | undefined => {
    if (!hostAllowed(req, port) || req.headers.origin !== undefined) return undefined;
    const { token } = parseRequest(req);
    return token ? grantFor(token) : undefined;
  };

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const grant = admitted(req);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=UTF-8" });
      res.end(JSON.stringify(body));
    };
    if (!grant) return json(404, { error: "Not found" });
    const { token, path, inHeader } = parseRequest(req);
    const route = path.replace(/\/+$/, "");
    if (req.method === "POST" && route === `/${BROWSER_USE_PATH}`) {
      void readJson(req).then(async (body) => {
        if (body === undefined) return json(400, { error: "Expected a JSON command" });
        const outcome = await grant.command(body);
        if (outcome.ok) json(200, outcome.reply);
        else json(400, { error: outcome.error });
      });
      return;
    }
    if (req.method !== "GET") return json(404, { error: "Not found" });
    if (route === "/json/version") {
      const ws = inHeader
        ? `ws://127.0.0.1:${port}/devtools/browser/${grant.browserId}`
        : urlsFor(token ?? "", grant).ws;
      const { product, protocolVersion, userAgent, jsVersion } = grant.version();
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
        grant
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
    const grant = admitted(req);
    const { path } = parseRequest(req);
    if (!grant || path !== `/devtools/browser/${grant.browserId}`) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    if (grant.connected()) {
      grant.refused();
      socket.end(
        "HTTP/1.1 409 Conflict\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\nThis browser control grant is in use by another client",
      );
      return;
    }
    sockets.handleUpgrade(req, socket, head, (ws) => {
      const client = grant.connect({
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

  const urlsFor = (token: string, grant: EndpointGrant) => ({
    http: `http://127.0.0.1:${port}/${token}/`,
    ws: `ws://127.0.0.1:${port}/${token}/devtools/browser/${grant.browserId}`,
  });

  return {
    port,
    urls: urlsFor,
    close: () => {
      for (const ws of sockets.clients) ws.terminate();
      server.close();
    },
  };
}
