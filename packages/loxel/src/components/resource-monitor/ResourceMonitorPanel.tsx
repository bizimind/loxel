import { ActivityIcon } from "lucide-react";

import { AppPanelHeader } from "@/components/app-panels/AppPanelHeader";

import { ResourceMonitor } from "./ResourceMonitor";

/**
 * The Resource Monitor as an app panel, in the column beside its toolbar.
 * Like the dialog, it only collects data while it is open; going to a tab from it leaves it open.
 */
export function ResourceMonitorPanel() {
  return (
    <div className="flex h-full flex-col">
      <AppPanelHeader id="resourceMonitor" title="Resource Monitor" Icon={ActivityIcon} />
      <ResourceMonitor onLeave={() => {}} focusFilter={false} inPanel />
    </div>
  );
}
