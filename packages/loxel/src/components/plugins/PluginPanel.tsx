import { useLayoutEffect, useRef } from "react";

import type { WorktreeRef } from "@/api/worktree-ref";
import { type PluginPageSlot, attachPluginPage, detachPluginPage } from "@/store/plugin-pages";
import type { KnownPluginPanel } from "@/store/plugins";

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
