import { describe, expect, test } from "bun:test";

import {
  type ControlGrantView,
  type ControlTab,
  ControlConnection,
} from "./browser-control-session";

type Message = Record<string, unknown>;

function setup() {
  const sentToGuest: { method: string; params: Message; sessionId?: string }[] = [];
  const tab: ControlTab = {
    targetId: "T1",
    title: () => "App",
    url: () => "http://localhost:5173/",
    send: (method, params, sessionId) => {
      sentToGuest.push({ method, params, sessionId });
      if (method === "Network.getAllCookies") {
        return Promise.resolve({ cookies: [{ domain: "localhost" }, { domain: ".bank.test" }] });
      }
      return Promise.resolve({ ok: method });
    },
  };
  const calls: string[] = [];
  const grant: ControlGrantView = {
    sites: new Set(["http://localhost"]),
    tabs: () => [tab],
    createTab: (url) => {
      calls.push(`create ${url}`);
      return Promise.resolve("T2");
    },
    closeTab: (targetId) => calls.push(`close ${targetId}`),
    resetTab: (targetId) => calls.push(`reset ${targetId}`),
    disconnect: () => calls.push("disconnect"),
    version: () => ({ product: "Chrome/140" }),
  };
  const toClient: Message[] = [];
  const connection = new ControlConnection(grant, (message) => toClient.push(message));
  let nextId = 1;
  const call = async (method: string, params: Message = {}, sessionId?: string) => {
    const id = nextId++;
    await connection.receive(JSON.stringify({ id, method, params, sessionId }));
    return toClient.find((message) => message.id === id);
  };
  const events = (method: string) => toClient.filter((message) => message.method === method);
  /** The session id of the `index`th page the client got attached to. */
  const attachedSession = (index = 0) => {
    const params = events("Target.attachedToTarget")[index]?.params as
      | { sessionId?: string }
      | undefined;
    if (!params?.sessionId) throw new Error(`no attached page ${index}`);
    return params.sessionId;
  };
  return { attachedSession, connection, call, events, toClient, sentToGuest, calls };
}

describe("ControlConnection", () => {
  test("attaches the grant's tabs as pages and relays their commands", async () => {
    const { call, events, sentToGuest } = setup();
    expect(
      (
        await call("Target.setAutoAttach", {
          autoAttach: true,
          waitForDebuggerOnStart: true,
          flatten: true,
        })
      )?.result,
    ).toEqual({});
    const [attached] = events("Target.attachedToTarget");
    const params = attached?.params as {
      sessionId: string;
      targetInfo: { type: string; targetId: string };
    };
    expect(params.targetInfo).toMatchObject({ type: "page", targetId: "T1" });

    const reply = await call("Runtime.evaluate", { expression: "1" }, params.sessionId);
    expect(reply).toMatchObject({
      sessionId: params.sessionId,
      result: { ok: "Runtime.evaluate" },
    });
    expect(sentToGuest.at(-1)).toEqual({
      method: "Runtime.evaluate",
      params: { expression: "1" },
      sessionId: undefined,
    });
  });

  test("refuses what reaches past the tab, and answers connect-time commands", async () => {
    const { call } = setup();
    expect(
      (await call("Browser.setDownloadBehavior", { behavior: "allowAndName" }))?.result,
    ).toEqual({});
    expect((await call("Target.createBrowserContext"))?.error).toBeDefined();
    expect(
      (await call("Browser.grantPermissions", { permissions: ["geolocation"] }))?.error,
    ).toBeDefined();
    expect((await call("Target.setAutoAttach", { autoAttach: true }))?.error).toBeDefined();
    expect((await call("Target.getBrowserContexts"))?.result).toEqual({ browserContextIds: [] });
  });

  test("answers root cookie reads with the grant's sites' cookies only", async () => {
    const { call } = setup();
    expect((await call("Storage.getCookies"))?.result).toEqual({
      cookies: [{ domain: "localhost" }],
    });
  });

  test("opens and closes tabs through the grant, and closes only the connection", async () => {
    const { call, calls } = setup();
    expect(
      (await call("Target.createTarget", { url: "http://localhost:5173/new" }))?.result,
    ).toEqual({ targetId: "T2" });
    await call("Target.closeTarget", { targetId: "T1" });
    expect((await call("Target.closeTarget", { targetId: "other" }))?.error).toBeDefined();
    expect(calls).toEqual(["create http://localhost:5173/new", "close T1"]);
  });

  test("keeps another site's frame to itself, and passes one on the grant's sites", async () => {
    const { connection, call, events, sentToGuest, attachedSession } = setup();
    await call("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
    const pageSession = attachedSession(0);

    connection.guestEvent("T1", "Target.attachedToTarget", {
      sessionId: "CHILD-BANK",
      targetInfo: { targetId: "F1", type: "iframe", url: "https://bank.test/" },
      waitingForDebugger: true,
    });
    expect(events("Target.attachedToTarget")).toHaveLength(1);
    expect(sentToGuest.map((c) => [c.method, c.sessionId])).toEqual([
      ["Runtime.runIfWaitingForDebugger", "CHILD-BANK"],
      ["Target.detachFromTarget", undefined],
    ]);
    expect((await call("Runtime.evaluate", {}, "CHILD-BANK"))?.error).toBeDefined();

    connection.guestEvent("T1", "Target.attachedToTarget", {
      sessionId: "CHILD-OWN",
      targetInfo: { targetId: "F2", type: "iframe", url: "http://localhost:8080/widget" },
      waitingForDebugger: true,
    });
    expect(events("Target.attachedToTarget").at(-1)).toMatchObject({ sessionId: pageSession });
    expect((await call("Runtime.evaluate", {}, "CHILD-OWN"))?.result).toEqual({
      ok: "Runtime.evaluate",
    });
    connection.guestEvent("T1", "Runtime.consoleAPICalled", { type: "log" }, "CHILD-OWN");
    expect(events("Runtime.consoleAPICalled").at(-1)).toMatchObject({ sessionId: "CHILD-OWN" });
  });

  test("a paused or closed tab detaches, and comes back under a new session", async () => {
    const { connection, call, events, attachedSession } = setup();
    await call("Target.setAutoAttach", {
      autoAttach: true,
      waitForDebuggerOnStart: true,
      flatten: true,
    });
    const first = attachedSession(0);
    connection.tabGone("T1");
    expect(events("Target.detachedFromTarget")[0]?.params).toEqual({
      sessionId: first,
      targetId: "T1",
    });
    expect((await call("Runtime.evaluate", {}, first))?.error).toBeDefined();
    connection.guestEvent("T1", "Runtime.consoleAPICalled", {});
    expect(events("Runtime.consoleAPICalled")).toHaveLength(0);

    connection.tabAvailable({
      targetId: "T1",
      title: () => "",
      url: () => "",
      send: () => Promise.resolve({}),
    });
    const second = attachedSession(1);
    expect(second).not.toBe(first);
  });

  test("Browser.close ends the connection, after answering", async () => {
    const { call, calls } = setup();
    expect((await call("Browser.close"))?.result).toEqual({});
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(calls).toEqual(["disconnect"]);
  });
});
