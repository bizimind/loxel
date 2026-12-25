/** Whether closing a center tab would leave edits behind that its file does not have. */
import type { IDockviewPanel } from "dockview-react";

import { type WorktreeRef, sameOptionalWorktreeRef } from "@/api/worktree-ref";
import { editableSideKey, workingTreeSideKey } from "@/components/diff/use-editable-side";
import { useCommentStore } from "@/store/comments";
import { type EditorKey, fileEditorKey, useEditorStateStore } from "@/store/editor-state";
import { getCenterPanelDef } from "@/store/panel-config";
import { getWorktreeUI } from "@/store/worktree-ui";
import { useWorktreeStore } from "@/store/worktrees";

import { findAdoptableEntry } from "./save-outbox";

/**
 * Whether `panel`, a tab of `worktree`, has unsaved edits. A tab not mounted has none in an editor,
 * but its last save can still wait in the outbox, for the tab to show again.
 */
export function hasUnsavedEdits(worktree: WorktreeRef, panel: IDockviewPanel): boolean {
  const { files } = useEditorStateStore.getState();
  const isUnsaved = (key: EditorKey) => (files.get(key)?.state ?? "clean") !== "clean";
  const { server } = worktree;
  const type = getCenterPanelDef(panel.id)?.type;
  if (type === "compare") {
    return (["old", "new"] as const).some((side) => isUnsaved(editableSideKey(panel.id, side)));
  }
  if (type === "diff") {
    const { selectedDiffFile } = getWorktreeUI(worktree).getState();
    if (
      selectedDiffFile !== null &&
      isUnsaved(workingTreeSideKey(server, `${worktree.path}/${selectedDiffFile}`))
    ) {
      return true;
    }
    // A review comment being written. The store holds the shown worktree's.
    const { activeWorktree } = useWorktreeStore.getState();
    return (
      sameOptionalWorktreeRef(worktree, activeWorktree) &&
      useCommentStore.getState().pendingAnchor !== null
    );
  }
  const filePath: unknown = panel.params?.filePath;
  if (typeof filePath !== "string") return false;
  return (
    isUnsaved(fileEditorKey(server, filePath)) || findAdoptableEntry(server, filePath) !== null
  );
}
