import { XIcon } from "lucide-react";

import { AppPanelModeToggle } from "@/components/app-panels/AppPanelModeToggle";
import { DialogShell } from "@/components/ui/dialog-shell";
import { useResourceMonitorStore } from "@/store/resource-monitor";

import { ResourceMonitor } from "./ResourceMonitor";

/** The Resource Monitor in a dialog. It only collects data while the dialog is open. */
export function ResourceMonitorDialog() {
  const isOpen = useResourceMonitorStore((s) => s.isOpen);
  const close = useResourceMonitorStore((s) => s.close);
  return (
    <DialogShell
      open={isOpen}
      onCancel={close}
      className="h-[85vh] w-full max-w-[min(calc(100%-2rem),840px)] overflow-hidden"
    >
      {isOpen && (
        <div className="flex h-full flex-col">
          <div className="border-border flex shrink-0 items-center justify-between border-b px-5 py-2">
            <h2 className="text-foreground text-sm font-semibold">Resource Monitor</h2>
            <div className="flex items-center gap-1.5">
              <AppPanelModeToggle id="resourceMonitor" className="p-1" />
              <button
                type="button"
                aria-label="Close"
                className="text-muted-foreground hover:text-foreground rounded-md p-1 transition-colors hover:bg-[var(--surface-2)]"
                onClick={close}
              >
                <XIcon className="size-4" />
              </button>
            </div>
          </div>
          <ResourceMonitor onLeave={close} />
        </div>
      )}
    </DialogShell>
  );
}
