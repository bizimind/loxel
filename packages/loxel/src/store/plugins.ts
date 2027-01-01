/** The plugins, as main has them (src/electron/plugins.ts). None outside the desktop app. */
import { create } from "zustand";

import type { PluginPanel } from "@/plugins/manifest";
import {
  type PluginInfo,
  type PluginPanelKey,
  type PluginRequest,
  type PluginRequestResult,
  type PluginsState,
  pluginPanelKey,
} from "@/plugins/plugin-state";

export const usePluginsStore = create<PluginsState>(() => ({ on: false, plugins: [] }));

/** Load the plugins and follow their changes. Call once, before the first render. */
export async function loadPlugins(): Promise<void> {
  const api = window.electronAPI;
  if (!api) return;
  api.onPluginsChanged((state) => usePluginsStore.setState(state));
  usePluginsStore.setState(await api.getPlugins());
}

/** Ask main to add, remove or change a plugin. */
export async function requestPlugins(request: PluginRequest): Promise<PluginRequestResult> {
  return (
    (await window.electronAPI?.requestPlugins(request)) ?? {
      ok: false,
      error: "Plugins need the desktop app",
    }
  );
}

export interface KnownPluginPanel {
  key: PluginPanelKey;
  plugin: PluginInfo;
  panel: PluginPanel;
}

/** Every panel of every plugin, turned off ones included. None while plugins are off. */
export function pluginPanels({ on, plugins }: PluginsState): KnownPluginPanel[] {
  if (!on) return [];
  return plugins.flatMap((plugin) =>
    plugin.panels.map((panel) => ({ key: pluginPanelKey(plugin.id, panel.id), plugin, panel })),
  );
}

export function findPluginPanel(
  key: string,
  state = usePluginsStore.getState(),
): KnownPluginPanel | undefined {
  return pluginPanels(state).find((known) => known.key === key);
}

/** The panel with this key. Undefined when plugins are off or its plugin was removed. */
export function usePluginPanel(key: string): KnownPluginPanel | undefined {
  // The store's parts, not the result: that is a new object each time.
  const state = usePluginsStore();
  return findPluginPanel(key, state);
}
