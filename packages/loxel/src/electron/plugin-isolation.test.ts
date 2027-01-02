/**
 * Runs Loxel's plugin modules in real Electron with a hostile plugin, and checks that it reaches
 * nothing (src/test/plugin-app/main.ts). Every "control" result is the same probe in an unprotected
 * page, to show that the probe would notice a leak.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { RUN_TIMEOUT_MS, runPluginApp } from "../test/plugin-app/run";

// CI's Linux machines have no display and none of Electron's libraries.
describe.skipIf(process.platform !== "darwin")("a hostile plugin in Electron", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "loxel-plugin-isolation-"));
  let results: Record<string, unknown>;

  beforeAll(async () => {
    results = await runPluginApp(dir);
  }, RUN_TIMEOUT_MS + 10_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test("the probes notice leaks in an unprotected page", () => {
    expect(results["control: requests"]).toBe(1);
    expect(results["control: names"]).toEqual(
      expect.arrayContaining(["prefetch.leak.test", "stun-page.leak.test", "turn-page.leak.test"]),
    );
  });

  test("its own page works: modules, files, theme and context", () => {
    expect(results).toMatchObject({
      "module script": "module ran",
      "own file": "own-file",
      "data image": "loaded",
      "theme variable": "#101010",
      context: {
        worktree: { name: "fix-login", branch: "fix/login", project: "shop" },
        input: null,
      },
      "own storage": "victim-secret",
    });
  });

  test("nothing it sent reached Loxel's server", () => {
    expect(results["requests that reached the server"]).toEqual([]);
    expect(results["image"]).toBe("blocked");
    expect(results["websocket"]).toBe("blocked");
    expect(results["remote script"]).toBe("blocked");
    expect(results["fetch"]).toStartWith("error:");
    expect(results["fetch no-cors"]).toStartWith("error:");
  });

  test("it can't send data out in the host names it looks up", () => {
    expect(results["names a plugin looked up"]).toEqual([]);
  });

  test("it can't leave its page, open windows or save files", () => {
    expect(results["url after navigating away"]).toBe("loxel-plugin://evil/index.html");
    expect(results["popup"]).toBe("null");
    expect(results["downloads"]).toBe(0);
  });

  test("it has no Node, no Loxel API and no script but its files", () => {
    expect(results["node"]).toBe("undefined,undefined,undefined");
    expect(results["inline script"]).toBe("undefined");
    expect(results["eval"]).toStartWith("error:");
    expect(results["service worker"]).toStartWith("error:");
    expect(results["clipboard"]).toStartWith("error:");
  });

  test("it can't read another plugin's files or storage, or files outside its folder", () => {
    expect(results["another plugin's storage"]).toBeNull();
    expect(results["another plugin's file"]).toStartWith("error:");
    expect(results["file outside its folder"]).toBe("Not found");
    expect(results["file above its folder"]).toBe("Not found");
  });

  test("its page attaches only on its own files, and only while plugins are on", () => {
    expect(results["attach while plugins are off"]).toBe(false);
    expect(results["attach on another plugin's files"]).toBe(false);
    expect(results["attach on a web page"]).toBe(false);
  });

  test("it can't open a panel without a click", () => {
    expect(results["open a panel without a click"]).toContain("only right after a click");
  });

  test("every call that needs a permission is refused to a plugin that asked for none", () => {
    const refused = Object.entries(results).filter(([name]) => name.startsWith("refused "));
    expect(refused).toHaveLength(8);
    for (const [, result] of refused) expect(result).toStartWith("error: Not allowed");
  });

  test("once disabled, a page still open gets nothing", () => {
    expect(results["storage call after disabling"]).toBe("error: The plugin is not running");
    expect(results["file after disabling"]).toBe(404);
  });
});
