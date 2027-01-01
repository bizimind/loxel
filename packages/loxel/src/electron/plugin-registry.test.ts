import { beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { writePlugin } from "../test/plugin-app/run";
import { PluginRegistry } from "./plugin-registry";

let dir: string;
let saved: string | null;
const onChange = mock(() => {});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "loxel-plugins-"));
  saved = null;
  onChange.mockClear();
  return () => rmSync(dir, { recursive: true, force: true });
});

function open(): PluginRegistry {
  return new PluginRegistry({
    file: {
      read: () => saved,
      write: (text) => {
        saved = text;
      },
    },
    loxelVersion: "0.1.451",
    onChange,
  });
}

const statusOf = (registry: PluginRegistry, id = "demo") =>
  registry.state.plugins.find((plugin) => plugin.id === id)?.status;

describe("PluginRegistry", () => {
  test("starts off, and runs nothing until it is turned on", async () => {
    const registry = open();
    registry.add(await writePlugin(dir, { id: "demo" }));
    expect(registry.state.on).toBe(false);
    expect(registry.running("demo")).toBeNull();

    registry.setOn(true);
    expect(registry.running("demo")?.manifest.id).toBe("demo");
  });

  test("keeps the plugins for the next run", async () => {
    const registry = open();
    registry.setOn(true);
    registry.add(await writePlugin(dir, { id: "demo" }));
    registry.setEnabled("demo", false);

    const next = open();
    expect(next.state.on).toBe(true);
    expect(statusOf(next)).toBe("disabled");
    expect(next.running("demo")).toBeNull();
  });

  test("starts with none, and off, when the saved state can't be read", () => {
    saved = `{"on":true}`;
    expect(open().state).toEqual({ on: false, plugins: [] });
  });

  test("refuses a folder without a manifest, and a second plugin with the same id", async () => {
    const registry = open();
    expect(() => registry.add(dir)).toThrow("No loxel-plugin.json");
    registry.add(await writePlugin(dir, { id: "demo" }));
    const other = await writePlugin(path.join(dir, "other"), { id: "demo" });
    expect(() => registry.add(other)).toThrow("already added");
  });

  test("refuses a plugin that needs a later Loxel", async () => {
    const folder = await writePlugin(dir, { id: "demo", minLoxelVersion: "9.0.0" });
    expect(() => open().add(folder)).toThrow("Needs Loxel 9.0.0");
  });

  test("a plugin whose manifest breaks stops, and keeps its panels' names", async () => {
    const registry = open();
    registry.setOn(true);
    const folder = await writePlugin(dir, { id: "demo" });
    registry.add(folder);
    await Bun.write(path.join(folder, "loxel-plugin.json"), "{");
    registry.refresh("demo");

    expect(statusOf(registry)).toBe("broken");
    expect(registry.running("demo")).toBeNull();
    expect(registry.state.plugins[0]?.panels[0]?.title).toBe("Main");

    await writePlugin(dir, { id: "demo" });
    registry.reload("demo");
    expect(statusOf(registry)).toBe("running");
  });

  test("a plugin can't take another id, and so another plugin's data, by editing its manifest", async () => {
    const registry = open();
    registry.setOn(true);
    const folder = await writePlugin(dir, { id: "demo" });
    registry.add(folder);
    const manifest = await Bun.file(path.join(folder, "loxel-plugin.json")).json();
    await Bun.write(
      path.join(folder, "loxel-plugin.json"),
      JSON.stringify({ ...manifest, id: "other" }),
    );
    registry.refresh("demo");
    expect(registry.running("demo")).toBeNull();
    expect(registry.running("other")).toBeNull();
    expect(registry.state.plugins[0]?.problem).toContain("Its id changed");
  });

  test("tells the windows only when a refresh changed something", async () => {
    const registry = open();
    registry.add(await writePlugin(dir, { id: "demo" }));
    onChange.mockClear();
    registry.refresh("demo");
    expect(onChange).not.toHaveBeenCalled();
  });
});
