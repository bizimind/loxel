import { useMemo } from "react";

import { localServerId } from "@/api/local-server";
import { formatWorktreeRef, worktreeRef } from "@/api/worktree-ref";
import { worktreeLabel, worktreeName } from "@/components/sidebar/worktree-labels";
import { getLanguageServerInfo } from "@/lib/lsp-client";
import type { ResourceNames } from "@/lib/resource-tree";
import { projectOf, projectRef, useProjectStore } from "@/store/projects";
import { useWorktreeStore } from "@/store/worktrees";

/** The names of projects and worktrees, as the sidebar shows them. */
export function useResourceNames(): ResourceNames {
  const projects = useProjectStore((s) => s.projects);
  const byProject = useWorktreeStore((s) => s.byProject);
  const worktrees = useMemo(
    () =>
      projects
        .filter(({ server }) => server === localServerId())
        .flatMap((project) => {
          const listed =
            byProject[formatWorktreeRef(projectRef(project))]?.worktrees ?? project.worktrees;
          const paths = listed.filter(({ pending }) => !pending).map(({ path }) => path);
          // The lists leave out the root checkout of a regular repo, which has tabs too.
          return project.isBare || paths.includes(project.path) ? paths : [project.path, ...paths];
        }),
    [projects, byProject],
  );
  return useMemo(
    () => ({
      worktrees,
      worktree: (path) => {
        const project = projectOf(worktreeRef(localServerId(), path), projects);
        if (!project) return null;
        const projectId = formatWorktreeRef(projectRef(project));
        const entry = byProject[projectId]?.worktrees.find((worktree) => worktree.path === path);
        const folder = path.split("/").findLast(Boolean) ?? path;
        return {
          projectId,
          project: project.name,
          label: entry ? worktreeLabel(entry) : folder,
          projectAvatar: { kind: "project", id: project.id, name: project.name },
          avatar: { kind: "worktree", name: entry ? worktreeName(entry) : folder },
        };
      },
      languageServer: getLanguageServerInfo,
    }),
    [projects, byProject, worktrees],
  );
}
