import { afterEach, describe, expect, spyOn, test } from "bun:test";

import type { BrowserControlResult } from "./api/browser-control-model";
import { pageCommandUrl } from "./api/browser-page-id";
import { requestBrowserControl, sendBrowserCommand } from "./browser-control-request";

const SERVER = "http://localhost";
const ALLOWED: BrowserControlResult = { status: "allowed", page: "lxp_1_cccccccccccccccccccccccc" };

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

describe("loxel browser-use requests", () => {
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

  const PAGE = { port: 1, secret: "abcdefghijklmnop" };

  test("posts the command to the page's address and reads the reply", async () => {
    const asked = answer({ status: 200, body: { output: "Clicked e1" } });
    const request = { command: "click" as const, args: ["e1"] };
    expect(await sendBrowserCommand(PAGE, request)).toEqual({
      status: "done",
      reply: { output: "Clicked e1" },
    });
    expect(pageCommandUrl(PAGE)).toBe("http://127.0.0.1:1/page/abcdefghijklmnop/command");
    expect(asked).toEqual([{ url: `POST ${pageCommandUrl(PAGE)}`, body: request }]);
  });

  test("a 400 is the command's error, and a 404 or a closed port a page no longer controlled", async () => {
    const request = { command: "snapshot" as const, args: [] };
    answer({ status: 400, body: { error: "No tab to act on" } });
    expect(await sendBrowserCommand(PAGE, request)).toEqual({
      status: "failed",
      message: "No tab to act on",
    });
    answer({ status: 404, body: { error: "Not found" } });
    expect(await sendBrowserCommand(PAGE, request)).toEqual({ status: "ended" });
    answer(Object.assign(new TypeError("Unable to connect"), { code: "ECONNREFUSED" }));
    expect(await sendBrowserCommand(PAGE, request)).toEqual({ status: "ended" });
    answer(new TypeError("socket hang up"));
    await expect(sendBrowserCommand(PAGE, request)).rejects.toThrow(
      "Lost contact with Loxel's browser control",
    );
  });
});
