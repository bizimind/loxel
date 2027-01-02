import type { IDockviewPanelHeaderProps } from "dockview-react";

import type { PluginTabParams } from "@/lib/panel-creators";
import { pluginIcon } from "@/store/plugin-icons";
import { usePluginPanel } from "@/store/plugins";

import { Tab, usePanelTitle } from "./tab";

export function PluginTab(props: IDockviewPanelHeaderProps<PluginTabParams>) {
  const known = usePluginPanel(props.params.panel);
  const savedTitle = usePanelTitle(props.api);
  const Icon = pluginIcon(known?.panel.icon);
  return (
    <Tab
      api={props.api}
      icon={<Icon className="size-3.5 shrink-0" />}
      title={known?.panel.title ?? savedTitle ?? "Plugin"}
    />
  );
}
