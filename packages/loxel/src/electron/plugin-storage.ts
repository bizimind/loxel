/** What plugins keep with `loxel.storage`: one JSON file per plugin. */
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { PluginError } from "../plugins/plugin-error";

/** The most one plugin can keep, as JSON text. */
export const MAX_STORAGE_BYTES = 1024 * 1024;

export class PluginStorage {
  /** Each plugin's values. A promise, so calls made while the file is read share the read. */
  private readonly values = new Map<string, Promise<Map<string, unknown>>>();
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly dir: string) {}

  async get(pluginId: string, key: string): Promise<unknown> {
    return (await this.load(pluginId)).get(key) ?? null;
  }

  async set(pluginId: string, key: string, value: unknown): Promise<void> {
    const values = await this.load(pluginId);
    const next = JSON.stringify(Object.fromEntries([...values, [key, value]]));
    if (Buffer.byteLength(next) > MAX_STORAGE_BYTES) {
      throw new PluginError("The plugin's storage is full (1 MB)");
    }
    values.set(key, value);
    await this.save(pluginId, next);
  }

  async remove(pluginId: string, key: string): Promise<void> {
    const values = await this.load(pluginId);
    if (values.delete(key)) await this.save(pluginId, JSON.stringify(Object.fromEntries(values)));
  }

  /** Forget everything the plugin kept. */
  clear(pluginId: string): Promise<void> {
    this.values.delete(pluginId);
    return this.inOrder(() => rm(this.file(pluginId), { force: true }));
  }

  private file(pluginId: string): string {
    return path.join(this.dir, `${pluginId}.json`);
  }

  private load(pluginId: string): Promise<Map<string, unknown>> {
    let values = this.values.get(pluginId);
    if (!values) {
      values = this.read(pluginId);
      this.values.set(pluginId, values);
    }
    return values;
  }

  private async read(pluginId: string): Promise<Map<string, unknown>> {
    try {
      const saved: unknown = JSON.parse(await readFile(this.file(pluginId), "utf8"));
      return new Map(Object.entries(saved as object));
    } catch {
      // Nothing kept yet, or a file that can't be read.
      return new Map();
    }
  }

  private save(pluginId: string, text: string): Promise<void> {
    return this.inOrder(async () => {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = this.file(pluginId);
      await writeFile(`${file}.tmp`, text, { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    });
  }

  private inOrder(write: () => Promise<void>): Promise<void> {
    const done = this.writes.then(write);
    this.writes = done.catch(() => {});
    return done;
  }
}
