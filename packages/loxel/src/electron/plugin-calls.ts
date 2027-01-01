/**
 * The SDK calls a plugin's page can make (src/plugins/loxel-plugin.d.ts). Each one says what it
 * takes and what it does. Main knows the plugin by its session; nothing here trusts the page.
 */
import { z } from "zod";

import {
  type PluginOpenRequest,
  type PluginPage,
  isPluginPanelKey,
  pluginPanelKey,
} from "../plugins/plugin-state";
import type { RunningPlugin } from "./plugin-registry";
import type { PluginStorage } from "./plugin-storage";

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
  open: (request: Omit<PluginOpenRequest, "from">) => void;
}

type PluginCall = (args: unknown, caller: PluginCaller) => unknown;

/** A call that takes what `args` describes. */
function call<Args>(definition: {
  args: z.ZodType<Args>;
  run: (args: Args, caller: PluginCaller) => unknown;
}): PluginCall {
  return (raw, caller) => {
    const args = definition.args.safeParse(raw);
    if (args.success) return definition.run(args.data, caller);
    const [issue] = args.error.issues;
    throw new Error(`Invalid arguments: ${issue?.path.join(".")} ${issue?.message}`);
  };
}

const KeySchema = z.strictObject({ key: z.string().min(1).max(200) });

export const PLUGIN_CALLS: Record<string, PluginCall> = {
  "storage.get": call({ args: KeySchema, run: ({ key }, { id, storage }) => storage.get(id, key) }),
  "storage.set": call({
    args: KeySchema.extend({ value: z.json() }),
    run: ({ key, value }, { id, storage }) => storage.set(id, key, value),
  }),
  "storage.remove": call({
    args: KeySchema,
    run: ({ key }, { id, storage }) => storage.remove(id, key),
  }),
  openPanel: call({
    args: z.strictObject({
      panelId: z.string(),
      input: z
        .json()
        .refine((input) => JSON.stringify(input).length <= MAX_INPUT_LENGTH, "is too large"),
    }),
    run: ({ panelId, input }, { id, plugin, consumeActivation, open }) => {
      const key = pluginPanelKey(id, panelId);
      const isOwn = plugin.manifest.panels.some((panel) => panel.id === panelId);
      if (!isOwn || !isPluginPanelKey(key)) throw new Error(`No panel has the id "${panelId}"`);
      if (!consumeActivation()) throw new Error("openPanel works only right after a click or key");
      open({ panel: key, input });
    },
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
  if (!run) throw new Error("No such call");
  return run(args, caller);
}
