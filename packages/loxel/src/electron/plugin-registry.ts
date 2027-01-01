/**
 * The plugins the user added: their folders, whether they are on, and their manifests. Only
 * Loxel's windows can change them (plugins.ts). See docs/PLUGINS.md.
 */
import { realpathSync } from "node:fs";

import { z } from "zod";

import {
  PLUGIN_MANIFEST_FILE,
  type PluginManifest,
  PluginManifestSchema,
  isAtLeastVersion,
  parseManifest,
} from "../plugins/manifest";
import {
  type Permissions,
  PermissionsSchema,
  covers,
  samePermissions,
  stillAsked,
} from "../plugins/permissions";
import type { PluginInfo, PluginStatus, PluginsState } from "../plugins/plugin-state";
import { readManifestText } from "./plugin-files";

const SavedSchema = z.object({
  on: z.boolean(),
  plugins: z.array(
    z.object({
      folder: z.string(),
      enabled: z.boolean(),
      approved: PermissionsSchema.nullable(),
      /** The last manifest that could be read. */
      manifest: PluginManifestSchema,
    }),
  ),
});
type SavedState = z.infer<typeof SavedSchema>;

interface Plugin {
  folder: string;
  enabled: boolean;
  approved: Permissions | null;
  manifest: PluginManifest;
  problem: string | null;
  generation: number;
}

/** A plugin that may run now. */
export interface RunningPlugin {
  /** Its folder's real path, so links in the path to it don't matter. */
  root: string;
  /** The user approved all of its permissions. */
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
    for (const plugin of saved.plugins) {
      const { manifest } = plugin;
      this.plugins.set(manifest.id, { ...plugin, problem: null, generation: 0 });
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
    try {
      return { root: realpathSync(plugin.folder), manifest: plugin.manifest };
    } catch {
      // Its folder is gone.
      return null;
    }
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
      approved: null,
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

  /**
   * Approve `shown`, what the user saw. Refused when the manifest asks for something else by now.
   */
  approve(id: string, shown: Permissions): void {
    const plugin = this.require(id);
    this.loadManifest(id);
    if (!samePermissions(plugin.manifest.permissions, shown)) {
      this.changed();
      throw new Error(`${plugin.manifest.name} changed what it asks for. Review it again.`);
    }
    plugin.approved = plugin.manifest.permissions;
    this.changed();
  }

  /** Take the approval back. The plugin stops until it is approved again. */
  revoke(id: string): void {
    this.require(id).approved = null;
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
    const state = () => JSON.stringify([plugin.manifest, plugin.problem, plugin.approved]);
    const before = state();
    try {
      const manifest = readManifest(plugin.folder, this.options.loxelVersion);
      if (manifest.id !== id) {
        throw new Error(`Its id changed to "${manifest.id}". Remove the plugin and add it again.`);
      }
      plugin.manifest = manifest;
      plugin.problem = null;
      // What it stopped asking for needs a new question if it asks again.
      plugin.approved &&= stillAsked(plugin.approved, manifest.permissions);
    } catch (error) {
      plugin.problem = error instanceof Error ? error.message : String(error);
    }
    return state() !== before;
  }

  private require(id: string): Plugin {
    const plugin = this.plugins.get(id);
    if (!plugin) throw new Error(`No plugin has the id "${id}"`);
    return plugin;
  }

  private changed(): void {
    const saved: SavedState = {
      on: this.on,
      plugins: [...this.plugins.values()].map(({ folder, enabled, approved, manifest }) => ({
        folder,
        enabled,
        approved,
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
    text = readManifestText(folder, PLUGIN_MANIFEST_FILE);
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
  if (!plugin.approved || !covers(plugin.approved, plugin.manifest.permissions)) {
    return "needs-approval";
  }
  return "running";
}

function infoOf(plugin: Plugin): PluginInfo {
  const { manifest, folder, problem, generation, approved } = plugin;
  return {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    folder,
    status: statusOf(plugin),
    ...(problem === null ? {} : { problem }),
    panels: manifest.panels,
    asked: manifest.permissions,
    approved,
    generation,
  };
}
