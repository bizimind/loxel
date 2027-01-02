import { PuzzleIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { reviewPlugin } from "@/lib/plugin-approval";
import { runPluginRequest } from "@/lib/plugin-panels";
import { type KnownPluginPanel, usePluginsStore } from "@/store/plugins";
import { useSettingsStore } from "@/store/settings-store";

/** What a plugin's panel shows while its plugin doesn't run, and the way to get it running. */
export function PluginPlaceholder({ known }: { known: KnownPluginPanel | undefined }) {
  const on = usePluginsStore((s) => s.on);
  const openSettings = () => useSettingsStore.getState().openSettings("plugins");
  const { message, detail, action } = describe(known, on, openSettings);
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center">
      <PuzzleIcon className="text-muted-foreground size-8" strokeWidth={1.5} />
      <div className="max-w-80 space-y-1">
        <p className="text-foreground text-[13px] font-medium">{message}</p>
        <p className="text-muted-foreground text-xs">{detail}</p>
      </div>
      <Button variant="outline" size="sm" onClick={action.run}>
        {action.label}
      </Button>
    </div>
  );
}

interface Description {
  message: string;
  detail: string;
  action: { label: string; run: () => void };
}

function describe(
  known: KnownPluginPanel | undefined,
  on: boolean,
  openSettings: () => void,
): Description {
  const settings = { label: "Plugin Settings", run: openSettings };
  if (!on) {
    return {
      message: "Plugins are off",
      detail: "Turn them on in Settings to use this panel.",
      action: settings,
    };
  }
  if (!known) {
    return {
      message: "This plugin was removed",
      detail: "Add it again in Settings, or close this panel.",
      action: settings,
    };
  }
  const { id, name, problem } = known.plugin;
  if (known.plugin.status === "disabled") {
    return {
      message: `${name} is disabled`,
      detail: "None of its code is running. The panel keeps its place.",
      action: {
        label: "Enable",
        run: () => void runPluginRequest({ type: "set-enabled", id, enabled: true }),
      },
    };
  }
  if (known.plugin.status === "needs-approval") {
    return {
      message: known.plugin.approved
        ? `${name} asks for more access`
        : `${name} needs your approval`,
      detail: "None of its code runs until you have seen what it asks for.",
      action: { label: "Review", run: () => void reviewPlugin(id) },
    };
  }
  return {
    message: `${name} can't run`,
    detail: problem ?? "",
    action: { label: "Try Again", run: () => void runPluginRequest({ type: "reload", id }) },
  };
}
