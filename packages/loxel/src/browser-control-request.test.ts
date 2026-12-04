import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { BrowserControlResult } from "./api/browser-control-model";
import { requestBrowserControl } from "./browser-control-request";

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
