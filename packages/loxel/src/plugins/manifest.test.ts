import { describe, expect, test } from "bun:test";

import { isAtLeastVersion, parseManifest } from "./manifest";

const manifest = (changes: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "github",
    name: "GitHub",
    version: "1.0.0",
    minLoxelVersion: "0.1.0",
    panels: [{ id: "list", title: "GitHub", place: "editor", page: "list.html" }],
    ...changes,
  });
const panel = (changes: Record<string, unknown>) =>
  manifest({
    panels: [{ id: "list", title: "GitHub", place: "editor", page: "list.html", ...changes }],
  });

describe("parseManifest", () => {
  test("reads a manifest and gives a panel without an icon the default one", () => {
    expect(parseManifest(manifest()).panels[0]?.icon).toBe("puzzle");
  });

  test.each([
    ["text that is not JSON", "{", "not valid JSON"],
    ["a misspelled key", manifest({ permision: {} }), "Unrecognized key"],
    ["an id that can't be in a URL", manifest({ id: "../x" }), "id: must be lowercase"],
    ["a page above the folder", panel({ page: "a/../../x.html" }), "must stay in the plugin's"],
    ["a page with an absolute path", panel({ page: "/etc/x.html" }), "must be an .html file"],
    ["a page on the web", panel({ page: "https://example.com/x.html" }), "must be an .html file"],
    ["an unknown place", panel({ place: "window" }), "panels.0.place"],
    ["no panels", manifest({ panels: [] }), "panels"],
    [
      "two panels with one id",
      manifest({
        panels: ["a", "b"].map((title) => ({ id: "x", title, place: "editor", page: "x.html" })),
      }),
      "must have different ids",
    ],
  ])("refuses %s", (_case, text, message) => {
    expect(() => parseManifest(text)).toThrow(message);
  });
});

test("isAtLeastVersion compares numbers, not text", () => {
  expect(isAtLeastVersion("0.1.451", "0.1.99")).toBe(true);
  expect(isAtLeastVersion("0.1.451", "0.1.451")).toBe(true);
  expect(isAtLeastVersion("0.1.451", "0.2.0")).toBe(false);
});
