import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { BrowserControlResult } from "./api/browser-control-model";
import {
  requestBrowserControl,
  sendBrowserCommand,
  terminalBrowserEndpoint,
} from "./browser-control-request";

const SERVER = "http://localhost";
const ALLOWED: BrowserControlResult = {
  status: "allowed",
  endpoint: { http: "http://127.0.0.1:1/t/", ws: "ws://127.0.0.1:1/t/devtools/browser/b" },
};

describe("requestBrowserControl", () => {
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;

  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  /** Answer the request with `posted`, then each poll with the next of `polls`, repeating the last. */
  function serve(posted: { status: number; body: unknown }, polls: Array<[number, unknown]>) {
    const urls: string[] = [];
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(`${init?.method ?? "GET"} ${String(input)}`);
      if (init?.method === "POST") return Response.json(posted.body, { status: posted.status });
      const polled = urls.filter((url) => url.startsWith("GET")).length;
      const [status, body] = polls[Math.min(polled - 1, polls.length - 1)]!;
      return Response.json(body, { status });
    };
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(fakeFetch, { preconnect: globalThis.fetch.preconnect }),
    );
    return urls;
  }

  const accepted = { status: 202, body: { requestId: "r1" } };
  const options = { pollIntervalMs: 0, windowWaitMs: 0 };

  test("polls until the user answers", async () => {
    let asked = 0;
    const urls = serve(accepted, [
      [200, { status: "pending" }],
      [200, ALLOWED],
    ]);

    const result = await requestBrowserControl(
      SERVER,
      { url: "https://x.dev" },
      { ...options, onAsked: () => (asked += 1) },
    );

    expect(result).toEqual(ALLOWED);
    expect(asked).toBe(1);
    expect(urls).toEqual([
      `POST ${SERVER}/api/browser-control`,
      `GET ${SERVER}/api/browser-control/r1`,
      `GET ${SERVER}/api/browser-control/r1`,
    ]);
  });

  test("fails when the server lost the request", async () => {
    serve(accepted, [[404, { error: "No such request" }]]);
    await expect(requestBrowserControl(SERVER, { tab: "Docs" }, options)).rejects.toThrow(
      "Loxel lost the control request",
    );
  });

  test("fails with the server's error when it refuses the request", async () => {
    serve({ status: 503, body: { error: "No Loxel window is open" } }, []);
    await expect(requestBrowserControl(SERVER, { tab: "Docs" }, options)).rejects.toThrow(
      "No Loxel window is open",
    );
  });

  test("gives up on a request still pending", async () => {
    serve(accepted, [[200, { status: "pending" }]]);
    const result = await requestBrowserControl(
      SERVER,
      { tab: "Docs" },
      { ...options, giveUpMs: 0 },
    );
    expect(result).toMatchObject({ status: "refused", reason: "timeout" });
  });
});

describe("loxel browser requests", () => {
  let fetchSpy: ReturnType<typeof spyOn<typeof globalThis, "fetch">> | null = null;

  afterEach(() => {
    fetchSpy?.mockRestore();
    fetchSpy = null;
  });

  /** Answer every request with `reply` (or throw it), recording what was asked. */
  function answer(reply: { status: number; body: unknown } | Error) {
    const asked: Array<{ url: string; body: unknown }> = [];
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      asked.push({
        url: `${init?.method ?? "GET"} ${String(input)}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      if (reply instanceof Error) throw reply;
      return Response.json(reply.body, { status: reply.status });
    };
    fetchSpy = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(fakeFetch, { preconnect: globalThis.fetch.preconnect }),
    );
    return asked;
  }

  test("finds the terminal's endpoint on the server, or none", async () => {
    const asked = answer({ status: 200, body: { endpoint: "http://127.0.0.1:1/t/" } });
    expect(await terminalBrowserEndpoint(SERVER, "t 1")).toBe("http://127.0.0.1:1/t/");
    expect(asked[0]?.url).toBe(`GET ${SERVER}/api/browser-control/terminal/t%201`);
    answer({ status: 404, body: { error: "This terminal controls no browser tab" } });
    expect(await terminalBrowserEndpoint(SERVER, "t1")).toBeNull();
  });

  test("posts the command to the endpoint and reads the reply", async () => {
    const asked = answer({ status: 200, body: { output: "Clicked e1" } });
    const request = { command: "click" as const, args: ["e1"] };
    expect(await sendBrowserCommand("http://127.0.0.1:1/t", request)).toEqual({
      status: "done",
      reply: { output: "Clicked e1" },
    });
    expect(asked).toEqual([{ url: "POST http://127.0.0.1:1/t/loxel/command", body: request }]);
  });

  test("a 400 is the command's error, and a 404 or a closed port an ended grant", async () => {
    const request = { command: "snapshot" as const, args: [] };
    answer({ status: 400, body: { error: "No tab to act on" } });
    expect(await sendBrowserCommand("http://127.0.0.1:1/t/", request)).toEqual({
      status: "failed",
      message: "No tab to act on",
    });
    answer({ status: 404, body: { error: "Not found" } });
    expect(await sendBrowserCommand("http://127.0.0.1:1/t/", request)).toEqual({ status: "ended" });
    answer(Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" }));
    expect(await sendBrowserCommand("http://127.0.0.1:1/t/", request)).toEqual({ status: "ended" });
    await expect(sendBrowserCommand("ws://127.0.0.1:1/t/", request)).rejects.toThrow(
      "must be the http:// endpoint",
    );
  });
});
