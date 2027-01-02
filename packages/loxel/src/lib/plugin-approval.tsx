/** Asking the user what a plugin may do. Main keeps the answer (src/electron/plugin-registry.ts). */
import { PluginPermissions } from "@/components/plugins/PluginPermissions";
import { requestConfirmation } from "@/components/ui/confirm-dialog-host";
import { usePluginsStore } from "@/store/plugins";

import { runPluginRequest } from "./plugin-panels";

/** Show what the plugin asks for, and approve exactly that if the user agrees. */
export async function reviewPlugin(id: string): Promise<void> {
  const plugin = usePluginsStore.getState().plugins.find((candidate) => candidate.id === id);
  if (!plugin) return;
  const { name, folder, asked, approved } = plugin;
  const agreed = await requestConfirmation({
    title: approved ? `${name} asks for more access` : `Allow ${name} to run?`,
    description: (
      <div className="space-y-3">
        <p className="break-all">{folder}</p>
        <PluginPermissions asked={asked} approved={approved} />
        <p>
          It can also see the name, branch and project of the worktree it is shown for.{" "}
          {asked.programs.length > 0
            ? "Its panels run in a sandbox, but the programs it runs do not."
            : "It runs in a sandbox, and everything else is refused."}{" "}
          Loxel asks again if it wants more.
        </p>
      </div>
    ),
    confirmLabel: "Allow",
    cancelLabel: "Not Now",
    wide: true,
  });
  if (agreed) await runPluginRequest({ type: "approve", id, permissions: asked });
}
