import { beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { MAX_STORAGE_BYTES, PluginStorage } from "./plugin-storage";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "loxel-plugin-storage-"));
  return () => rmSync(dir, { recursive: true, force: true });
});

test("keeps values between runs, apart for each plugin", async () => {
  const storage = new PluginStorage(dir);
  await storage.set("a", "filter", { state: "open" });
  await storage.set("b", "filter", "b's");

  const next = new PluginStorage(dir);
  expect(await next.get("a", "filter")).toEqual({ state: "open" });
  expect(await next.get("b", "filter")).toBe("b's");
  expect(await next.get("a", "missing")).toBeNull();
});

test("keeps every value set at the same time", async () => {
  const storage = new PluginStorage(dir);
  await Promise.all(["x", "y", "z"].map((key) => storage.set("a", key, key)));
  const next = new PluginStorage(dir);
  expect(await Promise.all(["x", "y", "z"].map((key) => next.get("a", key)))).toEqual([
    "x",
    "y",
    "z",
  ]);
});

test("refuses more than the limit and keeps what was there", async () => {
  const storage = new PluginStorage(dir);
  await storage.set("a", "key", "kept");
  expect(storage.set("a", "key", "x".repeat(MAX_STORAGE_BYTES))).rejects.toThrow("full");
  expect(await storage.get("a", "key")).toBe("kept");
});

test("forgets a removed plugin's values", async () => {
  const storage = new PluginStorage(dir);
  await storage.set("a", "key", "secret");
  await storage.clear("a");
  expect(await storage.get("a", "key")).toBeNull();
  expect(await new PluginStorage(dir).get("a", "key")).toBeNull();
});
