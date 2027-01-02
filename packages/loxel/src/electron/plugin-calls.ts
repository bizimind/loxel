/**
 * The SDK calls a plugin's page can make (src/plugins/loxel-plugin.d.ts). Each one says what it
 * takes, whether the plugin's approved permissions allow it, and what it does. Main knows the plugin
 * by its session; nothing here trusts the page.
 */
import { z } from "zod";

import type { PluginDataRequest } from "../api/plugin-data-model";
import type { Permissions } from "../plugins/permissions";
import { PluginError } from "../plugins/plugin-error";
import {
  type PluginOpenRequest,
  type PluginPage,
  isPluginPanelKey,
  pluginPanelKey,
} from "../plugins/plugin-state";
import type { RunningPlugin } from "./plugin-registry";
import { PluginFetchSchema, approvedUrl, pluginFetch } from "./plugin-request";
import { MAX_STORAGE_BYTES, type PluginStorage } from "./plugin-storage";

/** The largest `input` a panel can be opened with, as JSON text. It is saved with the layout. */
const MAX_INPUT_LENGTH = 4096;

/** What a call works with, all of it from main. */
export interface PluginCaller {
  id: string;
  plugin: RunningPlugin;
  page: PluginPage;
  storage: PluginStorage;
  /** Use up the user's last click or key press in the page. False when there was none just now. */
  consumeActivation: () => boolean;
  open: (request: PluginOpenRequest) => void;
  /** Have the server read something, or run a program. */
  readData: (request: PluginDataRequest) => Promise<unknown>;
  fetch?: typeof pluginFetch;
}

/** The worktree the calling panel is about. Main has it from the window, never from the plugin. */
function worktreeOf({ page }: PluginCaller): string {
  if (page.worktreePath === null) throw new PluginError("No worktree is open");
  return page.worktreePath;
}

type PluginCall = (args: unknown, caller: PluginCaller) => unknown;

/** A call that takes what `args` describes, for a plugin whose permissions pass `allows`. */
function call<Args>(definition: {
  args: z.ZodType<Args>;
  allows: (permissions: Permissions, args: Args) => boolean;
  run: (args: Args, caller: PluginCaller) => unknown;
}): PluginCall {
  return (raw, caller) => {
    const args = definition.args.safeParse(raw);
    if (!args.success) {
      const [issue] = args.error.issues;
      throw new PluginError(`Invalid arguments: ${issue?.path.join(".")} ${issue?.message}`);
    }
    if (!definition.allows(caller.plugin.manifest.permissions, args.data)) {
      throw new PluginError("Not allowed: the plugin's manifest doesn't ask for this");
    }
    return definition.run(args.data, caller);
  };
}

/** For calls that reach nothing outside the plugin. */
const always = () => true;

const NoArgsSchema = z.strictObject({});
const PathSchema = z.strictObject({ path: z.string().max(4096) });
/**
 * A value of the plugin's own, as JSON text. Its length is checked before it is parsed, so a huge
 * one costs little.
 */
const jsonText = (maxLength: number) =>
  z
    .string()
    .max(maxLength, "is too large")
    .transform((text, context): unknown => {
      try {
        return JSON.parse(text);
      } catch {
        context.addIssue({ code: "custom", message: "is not JSON" });
        return z.NEVER;
      }
    });
const KeySchema = z.strictObject({ key: z.string().min(1).max(200) });

export const PLUGIN_CALLS: Record<string, PluginCall> = {
  "storage.get": call({
    args: KeySchema,
    allows: always,
    run: ({ key }, { id, storage }) => storage.get(id, key),
  }),
  "storage.set": call({
    args: KeySchema.extend({ value: jsonText(MAX_STORAGE_BYTES) }),
    allows: always,
    run: ({ key, value }, { id, storage }) => storage.set(id, key, value),
  }),
  "storage.remove": call({
    args: KeySchema,
    allows: always,
    run: ({ key }, { id, storage }) => storage.remove(id, key),
  }),
  openPanel: call({
    args: z.strictObject({ panelId: z.string(), input: jsonText(MAX_INPUT_LENGTH) }),
    allows: always,
    run: ({ panelId, input }, { id, plugin, consumeActivation, open }) => {
      const key = pluginPanelKey(id, panelId);
      const isOwn = plugin.manifest.panels.some((panel) => panel.id === panelId);
      if (!isOwn || !isPluginPanelKey(key))
        throw new PluginError(`No panel has the id "${panelId}"`);
      if (!consumeActivation())
        throw new PluginError("openPanel works only right after a click or key");
      open({ type: "panel", panel: key, input });
    },
  }),
  "worktrees.list": call({
    args: NoArgsSchema,
    allows: ({ read }) => read.includes("worktrees"),
    run: (_args, { readData }) => readData({ type: "worktrees" }),
  }),
  "git.status": call({
    args: NoArgsSchema,
    allows: ({ read }) => read.includes("git"),
    run: (_args, caller) => caller.readData({ type: "git-status", worktree: worktreeOf(caller) }),
  }),
  "git.log": call({
    args: z.strictObject({ limit: z.int().min(1).max(200).default(50) }),
    allows: ({ read }) => read.includes("git"),
    run: ({ limit }, caller) =>
      caller.readData({ type: "git-log", worktree: worktreeOf(caller), limit }),
  }),
  "files.read": call({
    args: PathSchema,
    allows: ({ read }) => read.includes("files"),
    run: ({ path }, caller) =>
      caller.readData({ type: "read-file", worktree: worktreeOf(caller), path }),
  }),
  "files.list": call({
    args: PathSchema,
    allows: ({ read }) => read.includes("files"),
    run: ({ path }, caller) =>
      caller.readData({ type: "list-files", worktree: worktreeOf(caller), path }),
  }),
  request: call({
    args: PluginFetchSchema,
    // `pluginFetch` checks the host, of every redirect too.
    allows: ({ hosts }) => hosts.length > 0,
    run: (request, { plugin, fetch = pluginFetch }) =>
      fetch(request, plugin.manifest.permissions.hosts),
  }),
  openLink: call({
    args: z.strictObject({ url: z.string().max(2048) }),
    allows: ({ links }) => links.length > 0,
    run: ({ url }, { plugin, consumeActivation, open }) => {
      const link = approvedUrl(url, plugin.manifest.permissions.links);
      if (!consumeActivation())
        throw new PluginError("openLink works only right after a click or key");
      open({ type: "link", url: link.href });
    },
  }),
  run: call({
    args: z.strictObject({
      program: z.string().max(64),
      args: z
        .array(
          z
            .string()
            .max(32_768)
            .refine((arg) => !arg.includes("\0"), "has a null character"),
        )
        .max(200)
        .default([]),
    }),
    allows: ({ programs }, { program }) => programs.includes(program),
    run: ({ program, args }, caller) =>
      caller.readData({ type: "run-program", worktree: worktreeOf(caller), program, args }),
  }),
};

/** Run an SDK call. Throws an error whose message the plugin gets. */
export async function callPlugin(
  method: unknown,
  args: unknown,
  caller: PluginCaller,
): Promise<unknown> {
  const run =
    typeof method === "string" && Object.hasOwn(PLUGIN_CALLS, method) ? PLUGIN_CALLS[method] : null;
  if (!run) throw new PluginError("No such call");
  return run(args, caller);
}
