/**
 * What main tells Loxel's windows about plugins, and what they ask it to do. Main owns the state
 * (src/electron/plugin-registry.ts).
 */
import { z } from "zod";

import type { PluginPanel } from "./manifest";
import { type Permissions, PermissionsSchema } from "./permissions";

/** Identifies a plugin's panel: in saved layouts, as an action and as a toolbar item. */
export type PluginPanelKey = `plugin:${string}/${string}`;

export function pluginPanelKey(pluginId: string, panelId: string): PluginPanelKey {
  return `plugin:${pluginId}/${panelId}`;
}

export function isPluginPanelKey(value: string): value is PluginPanelKey {
  return /^plugin:[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/.test(value);
}

/**
 * - `running`: its panels load.
 * - `disabled`: the user turned it off.
 * - `needs-approval`: it asks for something the user has not approved.
 * - `broken`: its folder or manifest can't be used; `problem` says why.
 */
export type PluginStatus = "running" | "disabled" | "needs-approval" | "broken";

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  folder: string;
  status: PluginStatus;
  problem?: string;
  /** From the last manifest that could be read, so a broken plugin keeps its panels' names. */
  panels: PluginPanel[];
  /** What its manifest asks for. */
  asked: Permissions;
  /** What the user approved of it, or null before the first answer. */
  approved: Permissions | null;
  /** Changes each time the plugin is loaded again, so its open pages reload. */
  generation: number;
}

export interface PluginsState {
  /** The Plugins switch in Settings. Off, no plugin code runs. */
  on: boolean;
  plugins: PluginInfo[];
}

/** What a window can ask main to do with plugins. */
export const PluginRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("set-on"), on: z.boolean() }),
  /** Asks for a folder with the system's dialog. */
  z.strictObject({ type: z.literal("add") }),
  z.strictObject({ type: z.literal("remove"), id: z.string() }),
  z.strictObject({ type: z.literal("set-enabled"), id: z.string(), enabled: z.boolean() }),
  z.strictObject({ type: z.literal("reload"), id: z.string() }),
  /** `permissions` is what the user was shown. */
  z.strictObject({ type: z.literal("approve"), id: z.string(), permissions: PermissionsSchema }),
  z.strictObject({ type: z.literal("revoke"), id: z.string() }),
]);
export type PluginRequest = z.infer<typeof PluginRequestSchema>;

/** `added`: the plugin an `add` added. */
export type PluginRequestResult = { ok: true; added?: string } | { ok: false; error: string };

/** The worktree a panel is about, as its plugin sees it. */
export const PluginWorktreeSchema = z.strictObject({
  name: z.string(),
  branch: z.string().nullable(),
  project: z.string(),
});

/** A page a window is about to show, or shows. `key` is the window's own name for it. */
export const PluginPageSchema = z.strictObject({
  key: z.string(),
  pluginId: z.string(),
  panelId: z.string(),
  worktree: PluginWorktreeSchema.nullable(),
  /** Where that worktree is. Main never tells the plugin. */
  worktreePath: z.string().nullable(),
  /** What the panel was opened with (`openPanel`). */
  input: z.unknown(),
});
export type PluginPage = z.infer<typeof PluginPageSchema>;

export const PluginThemeSchema = z.strictObject({
  type: z.enum(["light", "dark"]),
  /** CSS values by name, which the page gets as `--loxel-<name>`: colors, and the `font`. */
  values: z.record(z.string().regex(/^[a-z-]+$/), z.string().regex(/^[^{};]*$/)),
});
export type PluginTheme = z.infer<typeof PluginThemeSchema>;

/** Main to the window hosting a page: open one of the plugin's own panels, or an approved link. */
export type PluginOpenRequest =
  | { type: "panel"; panel: PluginPanelKey; input: unknown }
  | { type: "link"; url: string };
