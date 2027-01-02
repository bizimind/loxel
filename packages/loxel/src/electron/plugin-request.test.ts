import { describe, expect, mock, test } from "bun:test";

import { PluginFetchSchema, approvedUrl, pluginFetch } from "./plugin-request";

const HOSTS = ["api.example.com", "cdn.example.com"];
const request = (changes: Record<string, unknown> = {}) =>
  PluginFetchSchema.parse({ url: "https://api.example.com/x", ...changes });
const redirect = (location: string, status = 302) =>
  new Response(null, { status, headers: { location } });

test.each([
  ["another host", "https://evil.example.com/"],
  ["a longer name ending the same", "https://api.example.com.evil.test/"],
  ["http", "http://api.example.com/"],
  ["another port", "https://api.example.com:7433/"],
  ["a user name", "https://user:pw@api.example.com/"],
  ["the host as a user name", "https://api.example.com@evil.test/"],
  ["a file", "file:///etc/passwd"],
  ["this machine", "https://127.0.0.1/"],
  ["no address", "x"],
])("refuses %s", (_case, url) => {
  expect(() => approvedUrl(url, HOSTS)).toThrow();
});

describe("pluginFetch", () => {
  test("returns the status, headers and text, and sends no cookies", async () => {
    const send = mock(async () => new Response("hello", { status: 404, headers: { "x-a": "1" } }));
    const result = await pluginFetch(request(), HOSTS, send);
    expect(result).toMatchObject({ status: 404, body: "hello", headers: { "x-a": "1" } });
    expect(send.mock.calls[0]).toMatchObject([
      "https://api.example.com/x",
      { credentials: "omit", redirect: "manual" },
    ]);
  });

  test("never follows a redirect to a host that isn't approved", async () => {
    const send = mock(async () => redirect("http://127.0.0.1:7433/api/projects"));
    expect(pluginFetch(request(), HOSTS, send)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("leaves a token behind when it follows a redirect to another approved host", async () => {
    const answers = [redirect("https://cdn.example.com/file"), new Response("file")];
    const send = mock(async (_url: string, _init: RequestInit) => answers.shift()!);
    const headers = { authorization: "Bearer secret" };
    expect((await pluginFetch(request({ headers }), HOSTS, send)).body).toBe("file");
    expect(send.mock.calls.map(([, init]) => init.headers)).toEqual([headers, {}]);
  });

  test("gives up on a redirect loop, and on a response that is too large", async () => {
    const loop = async () => redirect("https://api.example.com/x");
    expect(pluginFetch(request(), HOSTS, loop)).rejects.toThrow("Too many redirects");
    const large = async () => new Response(new Uint8Array(6 * 1024 * 1024));
    expect(pluginFetch(request(), HOSTS, large)).rejects.toThrow("larger than 5 MB");
  });

  test.each(["Cookie", "host", "Origin", "Sec-Fetch-Site", "Proxy-Authorization"])(
    "refuses the header %s",
    (name) => {
      expect(() => request({ headers: { [name]: "x" } })).toThrow();
    },
  );
});
