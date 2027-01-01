import { beforeEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import type { Permissions } from "../plugins/permissions";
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

const NONE: Permissions = { read: [], hosts: [], links: [], commands: {} };

/** Add a plugin and approve what it asks for, as the user would. */
function addApproved(registry: PluginRegistry, folder: string): void {
  const id = registry.add(folder);
  registry.approve(id, registry.state.plugins.find((plugin) => plugin.id === id)!.asked);
}

const statusOf = (registry: PluginRegistry, id = "demo") =>
  registry.state.plugins.find((plugin) => plugin.id === id)?.status;

describe("PluginRegistry", () => {
  test("starts off, and runs nothing until it is turned on", async () => {
    const registry = open();
    addApproved(registry, await writePlugin(dir, { id: "demo" }));
    expect(registry.state.on).toBe(false);
    expect(registry.running("demo")).toBeNull();

    registry.setOn(true);
    expect(registry.running("demo")?.manifest.id).toBe("demo");
  });

  test("keeps the plugins for the next run", async () => {
    const registry = open();
    registry.setOn(true);
    addApproved(registry, await writePlugin(dir, { id: "demo" }));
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
    addApproved(registry, folder);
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
    addApproved(registry, folder);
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

  describe("approval", () => {
    const edit = (permissions: Partial<Permissions>) =>
      writePlugin(dir, { id: "demo", permissions });

    test("nothing runs before the user's answer, even a plugin that asks for nothing", async () => {
      const registry = open();
      registry.setOn(true);
      registry.add(await edit({}));
      expect(statusOf(registry)).toBe("needs-approval");
      expect(registry.running("demo")).toBeNull();
      registry.approve("demo", NONE);
      expect(registry.running("demo")).not.toBeNull();
    });

    test("a manifest that asks for more stops the plugin until the user answers", async () => {
      const registry = open();
      registry.setOn(true);
      addApproved(registry, await edit({ read: ["git"] }));
      await edit({ read: ["git", "files"] });
      registry.refresh("demo");
      expect(statusOf(registry)).toBe("needs-approval");
      expect(registry.running("demo")).toBeNull();
      // Also after a restart.
      expect(open().running("demo")).toBeNull();
    });

    test("a manifest that asks for less keeps running", async () => {
      const registry = open();
      registry.setOn(true);
      addApproved(registry, await edit({ read: ["git", "files"] }));
      await edit({ read: ["git"] });
      registry.refresh("demo");
      expect(registry.running("demo")?.manifest.permissions.read).toEqual(["git"]);
    });

    test("asking again for what it dropped is a new question", async () => {
      const registry = open();
      registry.setOn(true);
      addApproved(registry, await edit({ read: ["git", "files"] }));
      await edit({ read: ["git"] });
      registry.refresh("demo");
      await edit({ read: ["git", "files"] });
      registry.refresh("demo");
      expect(statusOf(registry)).toBe("needs-approval");
    });

    test("approving what was shown does not approve what the manifest asks for by then", async () => {
      const registry = open();
      registry.setOn(true);
      registry.add(await edit({}));
      await edit({ read: ["files"] });
      expect(() => registry.approve("demo", NONE)).toThrow("changed what it asks for");
      expect(registry.running("demo")).toBeNull();
    });

    test("revoking stops the plugin", async () => {
      const registry = open();
      registry.setOn(true);
      addApproved(registry, await edit({ read: ["git"] }));
      registry.revoke("demo");
      expect(registry.running("demo")).toBeNull();
      expect(registry.state.plugins[0]?.approved).toBeNull();
    });

    test("a plugin added again after it was removed asks again", async () => {
      const registry = open();
      registry.setOn(true);
      const folder = await edit({ read: ["git"] });
      addApproved(registry, folder);
      registry.remove("demo");
      registry.add(folder);
      expect(statusOf(registry)).toBe("needs-approval");
    });
  });
});
