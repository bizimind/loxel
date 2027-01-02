import { FolderPlusIcon, RotateCwIcon, Trash2Icon } from "lucide-react";

import { PluginPermissions } from "@/components/plugins/PluginPermissions";
import { Button } from "@/components/ui/button";
import { requestConfirmation } from "@/components/ui/confirm-dialog-host";
import { Switch } from "@/components/ui/switch";
import { reviewPlugin } from "@/lib/plugin-approval";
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
            Experimental. A plugin adds panels to Loxel from a folder on your computer. It can reach
            only what you approve.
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
          <Button variant="outline" size="xs" onClick={() => void addPlugin()}>
            <FolderPlusIcon />
            Add Plugin From Folder
          </Button>
        </>
      )}
    </div>
  );
}

/** Add a plugin, then ask what it may do. */
async function addPlugin(): Promise<void> {
  const result = await runPluginRequest({ type: "add" });
  if (result.ok && result.added !== undefined) await reviewPlugin(result.added);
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
  const { id, name, version, folder, status, problem, asked, approved } = plugin;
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
      {status === "needs-approval" && (
        <div className="flex items-center gap-2">
          <p className="text-warning flex-1 text-[11px]">
            {approved
              ? "It asks for more access, and is stopped until you answer."
              : "Not approved yet."}
          </p>
          <Button size="xs" onClick={() => void reviewPlugin(id)}>
            Review
          </Button>
        </div>
      )}
      {approved !== null && status !== "needs-approval" && (
        <details className="text-muted-foreground text-xs">
          <summary className="hover:text-foreground cursor-pointer text-[11px]">
            What it can do
          </summary>
          <div className="space-y-2 pt-2">
            <PluginPermissions asked={asked} approved={approved} />
            <Button
              variant="destructive-outline"
              size="xs"
              onClick={() => void runPluginRequest({ type: "revoke", id })}
            >
              Revoke Access
            </Button>
          </div>
        </details>
      )}
    </li>
  );
}
