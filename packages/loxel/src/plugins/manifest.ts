/**
 * A plugin's manifest, `loxel-plugin.json` in its folder. Plugins are untrusted, so the schema is
 * strict: an unknown or misspelled key is an error, never ignored.
 */
import { z } from "zod";

import { PermissionsSchema } from "./permissions";

export const PLUGIN_MANIFEST_FILE = "loxel-plugin.json";

/** Ids appear in URLs, file names and saved layouts. */
const IdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{0,39}$/,
    "must be lowercase letters, digits and dashes, starting with a letter",
  );

const VersionSchema = z.string().regex(/^\d+\.\d+\.\d+$/, "must look like 1.2.3");

/** The icons a panel can name. Plugins can't draw in Loxel's own window. */
export const PLUGIN_ICONS = [
  "puzzle",
  "git-pull-request",
  "circle-dot",
  "list",
  "chart",
  "activity",
  "calendar",
  "book",
] as const;
export type PluginIcon = (typeof PLUGIN_ICONS)[number];

/**
 * Where a panel lives: a tab of the editor area (`editor`), beside it for a worktree (`left`), under
 * it for a project (`bottom`), or at the window's edge for the whole app (`right`).
 */
export const PANEL_PLACES = ["editor", "left", "bottom", "right"] as const;
export type PanelPlace = (typeof PANEL_PLACES)[number];

const PanelSchema = z.strictObject({
  id: IdSchema,
  title: z.string().min(1).max(40),
  icon: z.enum(PLUGIN_ICONS).default("puzzle"),
  place: z.enum(PANEL_PLACES),
  /** The HTML file the panel shows, relative to the plugin's folder. */
  page: z
    .string()
    .regex(/^[\w-][\w./-]*\.html$/, "must be an .html file in the plugin's folder")
    .refine((page) => !page.split("/").includes(".."), "must stay in the plugin's folder"),
});
export type PluginPanel = z.infer<typeof PanelSchema>;

export const PluginManifestSchema = z.strictObject({
  /** For editors: completes and checks the file. Loxel ignores it. */
  $schema: z.string().optional(),
  id: IdSchema,
  name: z.string().min(1).max(40),
  version: VersionSchema,
  minLoxelVersion: VersionSchema,
  panels: z
    .array(PanelSchema)
    .min(1)
    .max(8)
    .refine(
      (panels) => new Set(panels.map((panel) => panel.id)).size === panels.length,
      "must have different ids",
    ),
  permissions: PermissionsSchema.prefault({}),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** Parse a manifest's text. Throws an error that says what to fix. */
export function parseManifest(text: string): PluginManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new Error(`${PLUGIN_MANIFEST_FILE} is not valid JSON`, { cause: error });
  }
  const parsed = PluginManifestSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const [issue] = parsed.error.issues;
  const where = issue?.path.join(".");
  throw new Error(
    `${PLUGIN_MANIFEST_FILE}: ${where ? `${where}: ` : ""}${issue?.message ?? "invalid"}`,
  );
}

/** Whether version `a` is at least version `b`. Both look like 1.2.3. */
export function isAtLeastVersion(a: string, b: string): boolean {
  const [left, right] = [a, b].map((version) => version.split(".").map(Number));
  for (let i = 0; i < 3; i++) {
    const difference = (left![i] ?? 0) - (right![i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return true;
}
