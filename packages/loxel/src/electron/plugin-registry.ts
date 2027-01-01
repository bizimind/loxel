/**
 * The plugins the user added: their folders, whether they are on, and their manifests. Only
 * Loxel's windows can change them (install-plugins.ts). See docs/PLUGINS.md.
 */
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import {
  PLUGIN_MANIFEST_FILE,
  type PluginManifest,
  PluginManifestSchema,
  isAtLeastVersion,
  parseManifest,
} from "../plugins/manifest";
import type { PluginInfo, PluginStatus, PluginsState } from "../plugins/plugin-state";

const SavedSchema = z.object({
  on: z.boolean(),
  plugins: z.array(
    z.object({
      folder: z.string(),
      enabled: z.boolean(),
      /** The last manifest that could be read. */
      manifest: PluginManifestSchema,
    }),
  ),
});
type SavedState = z.infer<typeof SavedSchema>;

interface Plugin {
  folder: string;
  enabled: boolean;
  manifest: PluginManifest;
  problem: string | null;
  generation: number;
}

/** A plugin that may run now. */
export interface RunningPlugin {
  /** Its folder's real path, so links in the path to it don't matter. */
  root: string;
  manifest: PluginManifest;
}

/** Where the state is kept between runs, as text. */
export interface PluginStateFile {
  read: () => string | null;
  write: (text: string) => void;
}

export class PluginRegistry {
  private on = false;
  private readonly plugins = new Map<string, Plugin>();

  constructor(
    private readonly options: { file: PluginStateFile; loxelVersion: string; onChange: () => void },
  ) {
    const saved = this.readSaved();
    this.on = saved.on;
    for (const { folder, enabled, manifest } of saved.plugins) {
      this.plugins.set(manifest.id, { folder, enabled, manifest, problem: null, generation: 0 });
      this.loadManifest(manifest.id);
    }
  }

  get state(): PluginsState {
    return { on: this.on, plugins: [...this.plugins.values()].map(infoOf) };
  }

  /** The plugin with this id if its code may run, else null. */
  running(id: string): RunningPlugin | null {
    const plugin = this.plugins.get(id);
    if (!this.on || !plugin || statusOf(plugin) !== "running") return null;
    return { root: realpathSync(plugin.folder), manifest: plugin.manifest };
  }

  setOn(on: boolean): void {
    this.on = on;
    this.changed();
  }

  /** Add the plugin in `folder`. Returns its id. Throws an error that says why it can't be added. */
  add(folder: string): string {
    const manifest = readManifest(folder, this.options.loxelVersion);
    const existing = this.plugins.get(manifest.id);
    if (existing) {
      throw new Error(
        `A plugin with the id "${manifest.id}" was already added: ${existing.folder}`,
      );
    }
    this.plugins.set(manifest.id, {
      folder,
      enabled: true,
      manifest,
      problem: null,
      generation: 0,
    });
    this.changed();
    return manifest.id;
  }

  remove(id: string): void {
    if (this.plugins.delete(id)) this.changed();
  }

  setEnabled(id: string, enabled: boolean): void {
    this.require(id).enabled = enabled;
    this.changed();
  }

  /** Read the plugin's manifest again and have its open pages reload. */
  reload(id: string): void {
    this.require(id).generation++;
    this.loadManifest(id);
    this.changed();
  }

  /**
   * Read the plugin's manifest again before one of its pages loads, so a page never runs with an
   * older manifest than its files.
   */
  refresh(id: string): void {
    if (this.plugins.has(id) && this.loadManifest(id)) this.changed();
  }

  /** Returns whether anything changed. */
  private loadManifest(id: string): boolean {
    const plugin = this.require(id);
    const before = JSON.stringify([plugin.manifest, plugin.problem]);
    try {
      const manifest = readManifest(plugin.folder, this.options.loxelVersion);
      if (manifest.id !== id) {
        throw new Error(`Its id changed to "${manifest.id}". Remove the plugin and add it again.`);
      }
      plugin.manifest = manifest;
      plugin.problem = null;
    } catch (error) {
      plugin.problem = error instanceof Error ? error.message : String(error);
    }
    return JSON.stringify([plugin.manifest, plugin.problem]) !== before;
  }

  private require(id: string): Plugin {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new Error(`No plugin has the id "${id}"`);
    return plugin;
  }

  private changed(): void {
    const saved: SavedState = {
      on: this.on,
      plugins: [...this.plugins.values()].map(({ folder, enabled, manifest }) => ({
        folder,
        enabled,
        manifest,
      })),
    };
    this.options.file.write(JSON.stringify(saved));
    this.options.onChange();
  }

  private readSaved(): SavedState {
    const none: SavedState = { on: false, plugins: [] };
    try {
      const text = this.options.file.read();
      if (text === null) return none;
      return SavedSchema.parse(JSON.parse(text));
    } catch (error) {
      console.warn("[plugins] Could not read the saved plugins; starting with none:", error);
      return none;
    }
  }
}

function readManifest(folder: string, loxelVersion: string): PluginManifest {
  let text: string;
  try {
    text = readFileSync(path.join(folder, PLUGIN_MANIFEST_FILE), "utf8");
  } catch (error) {
    throw new Error(`No ${PLUGIN_MANIFEST_FILE} could be read in ${folder}`, { cause: error });
  }
  const manifest = parseManifest(text);
  if (!isAtLeastVersion(loxelVersion, manifest.minLoxelVersion)) {
    throw new Error(`Needs Loxel ${manifest.minLoxelVersion} or later`);
  }
  return manifest;
}

function statusOf(plugin: Plugin): PluginStatus {
  if (!plugin.enabled) return "disabled";
  if (plugin.problem !== null) return "broken";
  return "running";
}

function infoOf(plugin: Plugin): PluginInfo {
  const { manifest, folder, problem, generation } = plugin;
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    folder,
    status: statusOf(plugin),
    ...(problem === null ? {} : { problem }),
    panels: manifest.panels,
    generation,
  };
}
