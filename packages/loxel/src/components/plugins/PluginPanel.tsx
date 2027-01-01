import { type ReactNode, useLayoutEffect, useRef } from "react";

import { type WorktreeRef, formatWorktreeRef } from "@/api/worktree-ref";
import { AppPanelHeader } from "@/components/app-panels/AppPanelHeader";
import { ToolPanelHeader } from "@/components/panels/ToolPanelHeader";
import type { PluginPanelKey } from "@/plugins/plugin-state";
import { pluginIcon } from "@/store/plugin-icons";
import { type PluginPageSlot, attachPluginPage, detachPluginPage } from "@/store/plugin-pages";
import { type KnownPluginPanel, usePluginPanel } from "@/store/plugins";
import { projectOf, projectRef, useProjectStore } from "@/store/projects";
import { useWorktreeStore } from "@/store/worktrees";

import { PluginPlaceholder } from "./PluginPlaceholder";

/** The place a running plugin's page is shown over (PluginPagePool.tsx). */
export function PluginPanelSlot({
  known,
  pageKey,
  worktree,
  input = null,
  panelId,
  onFocus,
}: {
  known: KnownPluginPanel;
  pageKey: string;
  worktree: WorktreeRef | null;
  input?: unknown;
} & Pick<PluginPageSlot, "panelId" | "onFocus">) {
  const ref = useRef<HTMLDivElement>(null);
  const { key: panel } = known;

  // Attached again on each change: the page stays, and gets the new worktree and input.
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    attachPluginPage({ key: pageKey, panel, worktree, input }, { element, panelId, onFocus });
  }, [pageKey, panel, worktree, input, panelId, onFocus]);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return () => detachPluginPage(pageKey, element);
  }, [pageKey]);

  return <div ref={ref} className="min-h-0 w-full flex-1" />;
}

/** A plugin's panel beside the editor area (a worktree's) or under it (a project's). */
export function PluginZonePanel({ panelKey }: { panelKey: PluginPanelKey }) {
  const worktree = useWorktreeStore((s) => s.activeWorktree);
  const projects = useProjectStore((s) => s.projects);
  const known = usePluginPanel(panelKey);
  const project = projectOf(worktree, projects);
  if (!worktree || !project || !known) return null;
  // One page per worktree, or per project.
  const about = known.panel.place === "left" ? worktree : projectRef(project);
  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      <ToolPanelHeader panelId={panelKey} />
      <PluginPanelBody
        panelKey={panelKey}
        pageKey={`${formatWorktreeRef(about)}|${panelKey}`}
        worktree={worktree}
      />
    </div>
  );
}

/** A plugin's panel for the whole app, in the column at the window's right edge. */
export function PluginAppPanel({ panelKey }: { panelKey: PluginPanelKey }) {
  const panel = usePluginPanel(panelKey)?.panel;
  return (
    <>
      <AppPanelHeader id={panelKey} title={panel?.title ?? ""} Icon={pluginIcon(panel?.icon)} />
      <PluginPanelBody panelKey={panelKey} pageKey={`app|${panelKey}`} worktree={null} />
    </>
  );
}

function PluginPanelBody({
  panelKey,
  pageKey,
  worktree,
}: {
  panelKey: PluginPanelKey;
  pageKey: string;
  worktree: WorktreeRef | null;
}): ReactNode {
  const known = usePluginPanel(panelKey);
  if (known?.plugin.status !== "running") return <PluginPlaceholder known={known} />;
  return <PluginPanelSlot known={known} pageKey={pageKey} worktree={worktree} panelId={panelKey} />;
}
