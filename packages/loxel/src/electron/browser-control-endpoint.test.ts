import { afterEach, describe, expect, test } from "bun:test";
import { request } from "node:http";

import { ws as WebSocket } from "playwright-core/lib/utilsBundle";

import {
  type ControlEndpoint,
  type EndpointGrant,
  startControlEndpoint,
} from "./browser-control-endpoint";

const TOKEN = "secret-token";

function fakeGrant() {
  const received: string[] = [];
  let open = false;
  let refusals = 0;
  const grant: EndpointGrant = {
    browserId: "B1",
    version: () => ({
      product: "Chrome/140",
      protocolVersion: "1.3",
      userAgent: "UA",
      jsVersion: "14",
    }),
    list: () => [{ id: "T1", title: "App", url: "http://localhost:5173/" }],
    connected: () => open,
    refused: () => refusals++,
    command: (request) => Promise.resolve({ ok: true, reply: { output: JSON.stringify(request) } }),
    connect: (socket) => {
      open = true;
      return {
        message: (data) => {
          received.push(data);
          socket.send(`echo ${data}`);
        },
        closed: () => {
          open = false;
        },
      };
    },
  };
  return { grant, received, refusals: () => refusals };
}

/** A GET with node's client: the DOM test preload replaces `fetch` with a browser's. */
function get(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: () => unknown }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers }, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += String(chunk)));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, json: () => JSON.parse(body) }));
    });
    req.on("error", reject);
    req.end();
  });
}

let endpoint: ControlEndpoint | null = null;
afterEach(() => endpoint?.close());

async function start() {
  const fake = fakeGrant();
  endpoint = await startControlEndpoint((token) => (token === TOKEN ? fake.grant : undefined));
  return { ...fake, endpoint, base: `http://127.0.0.1:${endpoint.port}` };
}

function connect(
  url: string,
  headers: Record<string, string> = {},
): Promise<InstanceType<typeof WebSocket> | number> {
  return new Promise((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.once("open", () => resolve(ws));
    ws.once("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.once("error", () => resolve(0));
  });
}

describe("browser control endpoint", () => {
  test("answers discovery under the token, naming the grant's WebSocket", async () => {
    const { base, endpoint: ep, grant } = await start();
    const version = (await get(`${base}/${TOKEN}/json/version/`)).json();
    expect(version).toMatchObject({
      Browser: "Chrome/140",
      webSocketDebuggerUrl: ep.urls(TOKEN, grant).ws,
    });
    const list = (await get(`${base}/${TOKEN}/json/list`)).json();
    expect(list).toEqual([
      { description: "", id: "T1", title: "App", type: "page", url: "http://localhost:5173/" },
    ]);
  });

  test("answers 404 to a wrong token, a web page and another host name", async () => {
    const { base } = await start();
    expect((await get(`${base}/wrong/json/version`)).status).toBe(404);
    expect(
      (await get(`${base}/${TOKEN}/json/version`, { Origin: "https://evil.test" })).status,
    ).toBe(404);
    expect((await get(`${base}/${TOKEN}/json/version`, { Host: "evil.test" })).status).toBe(404);
  });

  test("takes the token as a bearer header too, with URLs that leave it out", async () => {
    const { base, endpoint: ep } = await start();
    const version = (
      await get(`${base}/json/version`, { Authorization: `Bearer ${TOKEN}` })
    ).json();
    expect((version as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl).toBe(
      `ws://127.0.0.1:${ep.port}/devtools/browser/B1`,
    );
  });

  test("takes loxel browser commands under the token, from no web page", async () => {
    const { base } = await start();
    const post = (path: string, body: string, headers: Record<string, string> = {}) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = request(`${base}${path}`, { method: "POST", headers }, (res) => {
          let data = "";
          res.on("data", (chunk) => (data += String(chunk)));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: data }));
        });
        req.on("error", reject);
        req.end(body);
      });
    const command = JSON.stringify({ command: "snapshot", args: [] });
    const ok = await post(`/${TOKEN}/loxel/command`, command);
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ output: command });
    expect((await post(`/${TOKEN}/loxel/command`, "not json")).status).toBe(400);
    expect((await post("/wrong/loxel/command", command)).status).toBe(404);
    expect(
      (await post(`/${TOKEN}/loxel/command`, command, { Origin: "https://evil.test" })).status,
    ).toBe(404);
  });

  test("serves one client at a time and refuses the second", async () => {
    const { endpoint: ep, grant, received, refusals } = await start();
    const first = await connect(ep.urls(TOKEN, grant).ws);
    if (typeof first === "number") throw new Error(`connect failed: ${first}`);
    const echoed = new Promise((resolve) => {
      first.once("message", (data) => resolve(String(data)));
    });
    first.send("hello");
    expect(await echoed).toBe("echo hello");
    expect(received).toEqual(["hello"]);

    expect(await connect(ep.urls(TOKEN, grant).ws)).toBe(409);
    expect(refusals()).toBe(1);
    expect(await connect(`ws://127.0.0.1:${ep.port}/wrong/devtools/browser/B1`)).toBe(404);
    first.close();
  });
});
