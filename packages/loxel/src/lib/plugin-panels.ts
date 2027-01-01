/** Opening plugins' panels, and what the window tells plugins about its worktrees. */
import type { WorktreeRef, WorktreeRefKey } from "@/api/worktree-ref";
import { formatWorktreeRef } from "@/api/worktree-ref";
import { worktreeLabel } from "@/components/sidebar/worktree-labels";
import { showToast } from "@/components/ui/toast";
import type {
  PluginOpenRequest,
  PluginPage,
  PluginPanelKey,
  PluginRequest,
  PluginRequestResult,
} from "@/plugins/plugin-state";
import { findPluginPanel, requestPlugins } from "@/store/plugins";
import { type ListedProject, projectOf, projectRef } from "@/store/projects";
import type { useWorktreeStore } from "@/store/worktrees";

import { createBrowser, openPluginTab } from "./panel-creators";

/** Open a plugin's panel where it lives. `input` is what the plugin opened it with. */
export function openPluginPanel(key: PluginPanelKey, input?: unknown): void {
  const known = findPluginPanel(key);
  if (!known) return;
  openPluginTab(key, known.panel.title, input);
}

/** Open what a plugin's page asked for. Main has checked that it may. */
export function openForPlugin(request: PluginOpenRequest): void {
  if (request.type === "link") createBrowser(request.url);
  else openPluginPanel(request.panel, request.input);
}

/** Ask main for a change to the plugins, and say so if it can't be made. */
export async function runPluginRequest(request: PluginRequest): Promise<PluginRequestResult> {
  const result = await requestPlugins(request);
  if (!result.ok) showToast(result.error);
  return result;
}

/** A worktree as plugins see it: no paths, which would give away the user's name. */
export function pluginWorktree(
  worktree: WorktreeRef | null,
  projects: readonly ListedProject[],
  byProject: ReturnType<typeof useWorktreeStore.getState>["byProject"],
): PluginPage["worktree"] {
  const project = projectOf(worktree, projects);
  if (!worktree || !project) return null;
  const key: WorktreeRefKey = formatWorktreeRef(projectRef(project));
  const entry = byProject[key]?.worktrees.find(({ path }) => path === worktree.path);
  return {
    name: entry ? worktreeLabel(entry) : project.name,
    branch: entry?.branch ?? null,
    project: project.name,
  };
}
