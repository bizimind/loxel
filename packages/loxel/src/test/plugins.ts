import type { PanelPlace } from "@/plugins/manifest";
import type { PluginInfo } from "@/plugins/plugin-state";

/** A running plugin with one panel, `main`, as main tells the windows about it. */
export function testPlugin(
  changes: Partial<PluginInfo> = {},
  place: PanelPlace = "editor",
): PluginInfo {
  return {
    id: "demo",
    name: "Demo",
    version: "1.0.0",
    folder: "/plugins/demo",
    status: "running",
    panels: [{ id: "main", title: "Main", icon: "puzzle", place, page: "index.html" }],
    asked: { read: [], hosts: [], links: [], programs: [] },
    approved: { read: [], hosts: [], links: [], programs: [] },
    generation: 0,
    ...changes,
  };
}
