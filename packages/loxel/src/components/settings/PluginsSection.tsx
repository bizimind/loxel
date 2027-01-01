import { FolderPlusIcon, RotateCwIcon, Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { requestConfirmation } from "@/components/ui/confirm-dialog-host";
import { Switch } from "@/components/ui/switch";
import { runPluginRequest } from "@/lib/plugin-panels";
import type { PluginInfo } from "@/plugins/plugin-state";
import { usePluginsStore } from "@/store/plugins";

/** Settings > Plugins: the switch for all of them, and each one the user added. */
export function PluginsSection() {
  const on = usePluginsStore((s) => s.on);
  const plugins = usePluginsStore((s) => s.plugins);
  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-foreground text-sm font-medium">Plugins</h3>
          <p className="text-muted-foreground mt-1 text-xs">
            Experimental. A plugin adds panels to Loxel from a folder on your computer. It runs cut
            off from your files, Loxel and the network.
          </p>
        </div>
        <Switch
          checked={on}
          disabled={!window.electronAPI}
          aria-label="Plugins"
          onCheckedChange={(next) => void runPluginRequest({ type: "set-on", on: next })}
        />
      </div>
      {on && (
        <>
          {plugins.length > 0 && (
            <ul
              aria-label="Added plugins"
              className="divide-border/50 divide-y rounded-md bg-[var(--surface-2)]"
            >
              {plugins.map((plugin) => (
                <PluginRow key={plugin.id} plugin={plugin} />
              ))}
            </ul>
          )}
          <Button
            variant="outline"
            size="xs"
            onClick={() => void runPluginRequest({ type: "add" })}
          >
            <FolderPlusIcon />
            Add Plugin From Folder
          </Button>
        </>
      )}
    </div>
  );
}

async function removePlugin({ id, name }: PluginInfo): Promise<void> {
  const confirmed = await requestConfirmation({
    title: `Remove ${name}?`,
    description: "What it stored in Loxel is deleted. Its folder is not.",
    confirmLabel: "Remove",
    destructive: true,
  });
  if (confirmed) await runPluginRequest({ type: "remove", id });
}

function PluginRow({ plugin }: { plugin: PluginInfo }) {
  const { id, name, version, folder, status, problem } = plugin;
  return (
    <li aria-label={name} className="space-y-2 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className="text-foreground truncate text-xs font-medium">{name}</span>
            <span className="text-muted-foreground shrink-0 text-[10px]">{version}</span>
          </div>
          <div className="text-muted-foreground truncate text-[10px]" title={folder}>
            {folder}
          </div>
        </div>
        <Button
          variant="ghost"
          size="icon-xs"
          title="Reload from its folder"
          aria-label={`Reload ${name}`}
          onClick={() => void runPluginRequest({ type: "reload", id })}
        >
          <RotateCwIcon />
        </Button>
        <Button
          variant="ghost"
          size="icon-xs"
          title="Remove"
          aria-label={`Remove ${name}`}
          onClick={() => void removePlugin(plugin)}
        >
          <Trash2Icon />
        </Button>
        <Switch
          checked={status !== "disabled"}
          aria-label={`Enable ${name}`}
          onCheckedChange={(enabled) => void runPluginRequest({ type: "set-enabled", id, enabled })}
        />
      </div>
      {problem !== undefined && <p className="text-warning text-[11px]">{problem}</p>}
    </li>
  );
}
