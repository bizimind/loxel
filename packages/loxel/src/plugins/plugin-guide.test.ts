/** Holds the plugin docs on the site and the samples (examples/plugins) to what Loxel accepts. */
import { expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { PLUGIN_CALLS } from "@/electron/plugin-calls";
import { readPluginTheme } from "@/lib/plugin-theme";

import { PANEL_PLACES, PLUGIN_ICONS, parseManifest } from "./manifest";
import { READABLE } from "./permissions";

const EXAMPLES = path.resolve(import.meta.dirname, "../../examples/plugins");
const DOCS = path.resolve(import.meta.dirname, "../../../site/src/content/docs");
const readDoc = (name: string) => Bun.file(path.join(DOCS, name)).text();
const guide = (await readDoc("build-a-plugin.md")) + (await readDoc("plugin-sdk.md"));
const samplesPage = await readDoc("plugin-samples.mdx");
const samples = readdirSync(EXAMPLES, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? [entry.name] : [],
);

test.each(samples)("the sample %s has a valid manifest and its pages", async (name) => {
  const folder = path.join(EXAMPLES, name);
  const manifest = parseManifest(await Bun.file(path.join(folder, "loxel-plugin.json")).text());
  expect(manifest.id).toBe(name);
  for (const { page } of manifest.panels) expect(existsSync(path.join(folder, page))).toBe(true);
  expect(samplesPage).toContain(`examples/plugins/${name}/loxel-plugin.json?raw`);
});

test("the guide's manifests are valid", () => {
  const manifests = [...guide.matchAll(/```json\n([\s\S]*?)```/g)].map(([, text]) => text!);
  expect(manifests.length).toBeGreaterThan(0);
  for (const text of manifests) parseManifest(text);
});

test("the guide names every SDK call, place, icon, thing to read and theme variable", () => {
  const names = [
    ...Object.keys(PLUGIN_CALLS).map((call) =>
      call.startsWith("storage.") ? `loxel.${call}(` : `loxel.${call}`,
    ),
    ...[...PANEL_PLACES, ...PLUGIN_ICONS].map((name) => `\`${name}\``),
    ...READABLE.map((name) => `["${name}"]`),
    ...Object.keys(readPluginTheme().values).map((name) => `--loxel-${name}`),
  ];
  expect(names.filter((name) => !guide.includes(name))).toEqual([]);
});
