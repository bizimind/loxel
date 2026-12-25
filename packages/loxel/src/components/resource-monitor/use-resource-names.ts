import { useMemo } from "react";

import { localServerId } from "@/api/local-server";
import { formatWorktreeRef, worktreeRef } from "@/api/worktree-ref";
import { worktreeLabel } from "@/components/sidebar/worktree-labels";
import { getLanguageServerInfo } from "@/lib/lsp-client";
import type { ResourceNames } from "@/lib/resource-tree";
import { projectOf, projectRef, useProjectStore } from "@/store/projects";
import { useWorktreeStore } from "@/store/worktrees";

/** The names of projects and worktrees, as the sidebar shows them. */
export function useResourceNames(): ResourceNames {
  const projects = useProjectStore((s) => s.projects);
  const byProject = useWorktreeStore((s) => s.byProject);
  return useMemo(
    () => ({
      worktree: (path) => {
        const project = projectOf(worktreeRef(localServerId(), path), projects);
        if (!project) return null;
        const projectId = formatWorktreeRef(projectRef(project));
        const entry = byProject[projectId]?.worktrees.find((worktree) => worktree.path === path);
        return {
          projectId,
          project: project.name,
          label: entry ? worktreeLabel(entry) : (path.split("/").findLast(Boolean) ?? path),
        };
      },
      languageServer: getLanguageServerInfo,
    }),
    [projects, byProject],
  );
}
