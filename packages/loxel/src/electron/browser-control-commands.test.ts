import { describe, expect, test } from "bun:test";

import { SessionLedger, decidePageCommand } from "./browser-control-commands";
import { cookieDomainInSites, siteOf } from "./browser-site";

const sites = new Set(["http://localhost", "https://example.com"]);
const ledger = () => new SessionLedger(sites);
const decide = (method: string, params: Record<string, unknown> = {}, l = ledger()) =>
  decidePageCommand(method, params, l, sites);

describe("siteOf", () => {
  test("groups subdomains and ports into one site", () => {
    expect(siteOf("https://app.example.com:8443/x")).toBe("https://example.com");
    expect(siteOf("http://localhost:5173/")).toBe("http://localhost");
    expect(siteOf("https://user.github.io/")).toBe("https://user.github.io");
    expect(siteOf("http://127.0.0.1:3000")).toBe("http://127.0.0.1");
  });

  test("tells schemes apart and refuses non-web URLs", () => {
    expect(siteOf("https://localhost")).toBe("https://localhost");
    expect(siteOf("about:blank")).toBeNull();
    expect(siteOf("file:///etc/passwd")).toBeNull();
  });

  test("matches cookie domains by registrable host", () => {
    expect(cookieDomainInSites(".app.example.com", sites)).toBe(true);
    expect(cookieDomainInSites("localhost", sites)).toBe(true);
    expect(cookieDomainInSites(".mail.google.com", sites)).toBe(false);
  });
});

describe("decidePageCommand", () => {
  test("passes page commands and refuses unlisted ones", () => {
    expect(decide("Runtime.evaluate").action).toBe("forward");
    expect(decide("Input.dispatchMouseEvent").action).toBe("forward");
    expect(decide("Network.getAllCookies").action).toBe("refuse");
    expect(decide("Page.captureSnapshot").action).toBe("refuse");
    expect(decide("Page.setWebLifecycleState").action).toBe("refuse");
    expect(decide("Input.setIgnoreInputEvents").action).toBe("refuse");
    expect(decide("Network.loadNetworkResource").action).toBe("refuse");
    expect(decide("Target.attachToTarget").action).toBe("refuse");
    expect(decide("Some.futureCommand").action).toBe("refuse");
  });

  test("answers commands Loxel can't honor with success", () => {
    expect(decide("Page.setDownloadBehavior")).toEqual({ action: "reply", result: {} });
    expect(decide("Page.bringToFront")).toEqual({ action: "reply", result: {} });
  });

  test("cuts cookie answers down to the grant's sites", () => {
    const decision = decide("Network.getCookies");
    if (decision.action !== "forward" || !decision.result) throw new Error("expected a filter");
    const filtered = decision.result({
      cookies: [{ domain: ".example.com" }, { domain: "mail.google.com" }, { domain: "localhost" }],
    });
    expect(filtered).toEqual({ cookies: [{ domain: ".example.com" }, { domain: "localhost" }] });
  });

  test("sets and deletes cookies only on the grant's sites", () => {
    expect(
      decide("Network.setCookie", { name: "a", value: "b", url: "https://example.com/" }).action,
    ).toBe("forward");
    expect(
      decide("Network.setCookie", { name: "a", value: "b", domain: ".bank.test" }).action,
    ).toBe("refuse");
    expect(decide("Network.deleteCookies", { name: "a" }).action).toBe("refuse");
    expect(
      decide("Network.setCookies", {
        cookies: [
          { name: "a", value: "b", domain: "example.com" },
          { name: "c", value: "d", url: "https://bank.test" },
        ],
      }).action,
    ).toBe("refuse");
  });

  test("names storage only for the grant's origins", () => {
    expect(
      decide("Storage.clearDataForOrigin", { origin: "https://example.com", storageTypes: "all" })
        .action,
    ).toBe("forward");
    expect(
      decide("Storage.clearDataForOrigin", { origin: "https://bank.test", storageTypes: "all" })
        .action,
    ).toBe("refuse");
    expect(
      decide("DOMStorage.getDOMStorageItems", {
        storageId: { storageKey: "https://bank.test/", isLocalStorage: true },
      }).action,
    ).toBe("refuse");
    expect(decide("IndexedDB.requestDatabaseNames", {}).action).toBe("refuse");
  });

  test("blanks history entries on other sites", () => {
    const decision = decide("Page.getNavigationHistory");
    if (decision.action !== "forward" || !decision.result) throw new Error("expected a filter");
    expect(
      decision.result({
        currentIndex: 1,
        entries: [
          {
            id: 1,
            url: "https://bank.test/?token=secret",
            userTypedURL: "https://bank.test/",
            title: "Bank",
          },
          {
            id: 2,
            url: "https://example.com/",
            userTypedURL: "https://example.com/",
            title: "Example",
          },
        ],
      }),
    ).toEqual({
      currentIndex: 1,
      entries: [
        { id: 1, url: "about:blank", userTypedURL: "about:blank", title: "" },
        {
          id: 2,
          url: "https://example.com/",
          userTypedURL: "https://example.com/",
          title: "Example",
        },
      ],
    });
  });

  test("navigates only to web pages", () => {
    expect(decide("Page.navigate", { url: "https://bank.test/" }).action).toBe("forward");
    expect(decide("Page.navigate", { url: "file:///etc/passwd" }).action).toBe("refuse");
  });
});

describe("SessionLedger", () => {
  const sent = (
    l: SessionLedger,
    requestId: string,
    url: string,
    extra: Record<string, unknown> = {},
  ) => l.event("Network.requestWillBeSent", { requestId, request: { url }, ...extra });

  test("passes a request to the grant's sites with the extra info that came first", () => {
    const l = ledger();
    expect(l.event("Network.requestWillBeSentExtraInfo", { requestId: "1" }).events).toEqual([]);
    expect(sent(l, "1", "http://localhost:3000/api").events.map((e) => e.method)).toEqual([
      "Network.requestWillBeSentExtraInfo",
      "Network.requestWillBeSent",
    ]);
    expect(l.event("Network.responseReceived", { requestId: "1" }).events).toHaveLength(1);
    expect(decide("Network.getResponseBody", { requestId: "1" }, l).action).toBe("forward");
  });

  test("hides another site's request, its events and its body", () => {
    const l = ledger();
    expect(sent(l, "2", "https://mail.google.com/inbox").events).toEqual([]);
    expect(l.event("Network.responseReceived", { requestId: "2" }).events).toEqual([]);
    expect(decide("Network.getResponseBody", { requestId: "2" }, l).action).toBe("refuse");
  });

  test("taints a request whose redirect leaves the grant's sites, for good", () => {
    const l = ledger();
    sent(l, "3", "https://example.com/redirect");
    expect(sent(l, "3", "https://bank.test/account", { redirectResponse: {} }).events).toEqual([]);
    expect(sent(l, "3", "https://example.com/back", { redirectResponse: {} }).events).toEqual([]);
    expect(decide("Network.getResponseBody", { requestId: "3" }, l).action).toBe("refuse");
  });

  test("lets another site's paused request go on unseen, and refuses rewriting one off the grant", () => {
    const l = ledger();
    const paused = l.event("Fetch.requestPaused", {
      requestId: "f1",
      request: { url: "https://bank.test/" },
    });
    expect(paused.events).toEqual([]);
    expect(paused.commands).toEqual([
      { method: "Fetch.continueRequest", params: { requestId: "f1" } },
    ]);
    expect(decide("Fetch.fulfillRequest", { requestId: "f1" }, l).action).toBe("refuse");

    l.event("Fetch.requestPaused", { requestId: "f2", request: { url: "https://example.com/" } });
    expect(decide("Fetch.continueRequest", { requestId: "f2" }, l).action).toBe("forward");
    expect(
      decide("Fetch.continueRequest", { requestId: "f2", url: "https://bank.test/" }, l).action,
    ).toBe("refuse");
  });

  test("judges WebSockets by their HTTP scheme's site", () => {
    const l = ledger();
    expect(
      l.event("Network.webSocketCreated", { requestId: "w", url: "ws://localhost:5173/hmr" })
        .events,
    ).toHaveLength(1);
    expect(
      l.event("Network.webSocketCreated", { requestId: "x", url: "wss://bank.test/live" }).events,
    ).toEqual([]);
  });
});
