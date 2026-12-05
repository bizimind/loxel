import { afterEach, describe, expect, test } from "bun:test";
import { request } from "node:http";

import { ws as WebSocket } from "playwright-core/lib/utilsBundle";

import {
  type ClientView,
  type ControlEndpoint,
  type EndpointPage,
  startControlEndpoint,
} from "./browser-control-endpoint";

const SECRET = "page-secret-0123456789";

function fakePage() {
  const received: string[] = [];
  const connected = new Set<ClientView>();
  const page: EndpointPage = {
    browserId: "B1",
    version: () => ({
      product: "Chrome/140",
      protocolVersion: "1.3",
      userAgent: "UA",
      jsVersion: "14",
    }),
    list: () => [{ id: "T1", title: "App", url: "http://localhost:5173/" }],
    command: (body) => Promise.resolve({ ok: true, reply: { output: JSON.stringify(body) } }),
    // One client at a time, whatever its view, as when both views cover one tab.
    admits: () => connected.size === 0,
    connect: (view, socket) => {
      connected.add(view);
      return {
        message: (data) => {
          received.push(`${view}: ${data}`);
          socket.send(`echo ${data}`);
        },
        closed: () => connected.delete(view),
      };
    },
  };
  return { page, received };
}

/** A request with node's client: the DOM test preload replaces `fetch` with a browser's. */
function send(
  url: string,
  {
    method = "GET",
    headers = {},
    body,
  }: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<{ status: number; json: () => unknown }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += String(chunk)));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json: () => JSON.parse(data) }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

let endpoint: ControlEndpoint | null = null;
afterEach(() => endpoint?.close());

async function start() {
  const fake = fakePage();
  endpoint = await startControlEndpoint((secret) => (secret === SECRET ? fake.page : undefined));
  return { ...fake, endpoint, base: `http://127.0.0.1:${endpoint.port}` };
}

function connect(url: string): Promise<InstanceType<typeof WebSocket> | number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url);
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => resolve(0));
  });
}

describe("browser control endpoint", () => {
  test("answers discovery under the page's secret, naming the scope's WebSocket", async () => {
    const { base, endpoint: ep, page } = await start();
    const version = (await send(`${base}/page/${SECRET}/json/version/`)).json();
    expect(version).toMatchObject({
      Browser: "Chrome/140",
      webSocketDebuggerUrl: ep.urls(SECRET, page).ws,
    });
    const list = (await send(`${base}/page/${SECRET}/json/list`)).json();
    expect(list).toEqual([
      { description: "", id: "T1", title: "App", type: "page", url: "http://localhost:5173/" },
    ]);
  });

  test("answers 404 to a wrong secret, a web page and another host name", async () => {
    const { base } = await start();
    const version = `${base}/page/${SECRET}/json/version`;
    expect((await send(`${base}/page/wrong/json/version`)).status).toBe(404);
    expect((await send(`${base}/${SECRET}/json/version`)).status).toBe(404);
    expect((await send(version, { headers: { Origin: "https://evil.test" } })).status).toBe(404);
    expect((await send(version, { headers: { Host: "evil.test" } })).status).toBe(404);
  });

  test("takes the secret as a bearer header too, with URLs that leave it out", async () => {
    const { base, endpoint: ep } = await start();
    const version = (
      await send(`${base}/json/version`, { headers: { Authorization: `Bearer ${SECRET}` } })
    ).json();
    expect((version as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl).toBe(
      `ws://127.0.0.1:${ep.port}/devtools/browser/B1`,
    );
  });

  test("takes loxel browser-use commands under the secret, from no web page", async () => {
    const { base } = await start();
    const url = `${base}/page/${SECRET}/command`;
    const body = JSON.stringify({ command: "snapshot", args: [] });
    const ok = await send(url, { method: "POST", body });
    expect(ok.status).toBe(200);
    expect(ok.json()).toEqual({ output: body });
    expect((await send(url, { method: "POST", body: "not json" })).status).toBe(400);
    expect((await send(`${base}/page/wrong/command`, { method: "POST", body })).status).toBe(404);
    const fromPage = await send(url, {
      method: "POST",
      body,
      headers: { Origin: "https://e.test" },
    });
    expect(fromPage.status).toBe(404);
  });

  test("serves the scope and the page alone, one client per tab", async () => {
    const { endpoint: ep, page, received } = await start();
    const { ws, pageWs } = ep.urls(SECRET, page);
    const first = await connect(pageWs);
    if (typeof first === "number") throw new Error(`connect failed: ${first}`);
    const echoed = new Promise((resolve) => {
      first.once("message", (data) => resolve(String(data)));
    });
    first.send("hello");
    expect(await echoed).toBe("echo hello");
    expect(received).toEqual(["page: hello"]);

    expect(await connect(ws)).toBe(409);
    expect(await connect(`ws://127.0.0.1:${ep.port}/page/wrong/devtools/browser/B1`)).toBe(404);
    first.close();
  });
});
