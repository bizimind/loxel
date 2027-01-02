/** The unsaved edits a center tab holds, to save or discard before it closes. */
import { localServerId } from "@/api/local-server";
import type { WorktreeRef } from "@/api/worktree-ref";
import { editableSideKey, workingTreeSideKey } from "@/components/diff/use-editable-side";
import { type EditorKey, fileEditorKey, useEditorStateStore } from "@/store/editor-state";
import { getCenterPanelDef } from "@/store/panel-config";
import { getWorktreeUI } from "@/store/worktree-ui";

import { saveEditorContent } from "./save-editor-content";
import { forgetEditorSave } from "./save-outbox";

/** A center tab: its id, and the file it shows, if any. */
interface EditorTab {
  id: string;
  filePath?: string;
}

/** The keys of the editors a tab can have. `worktree` is null for Home. */
function editorKeys(worktree: WorktreeRef | null, { id, filePath }: EditorTab): EditorKey[] {
  const server = worktree?.server ?? localServerId();
  const type = getCenterPanelDef(id)?.type;
  if (type === "compare") return [editableSideKey(id, "old"), editableSideKey(id, "new")];
  if (type === "diff") {
    if (!worktree) return [];
    const { selectedDiffFile } = getWorktreeUI(worktree).getState();
    return selectedDiffFile === null
      ? []
      : [workingTreeSideKey(server, `${worktree.path}/${selectedDiffFile}`)];
  }
  return filePath === undefined ? [] : [fileEditorKey(server, filePath)];
}

/**
 * The editors of `tab` with unsaved edits. A tab not mounted has none: a save that failed as it
 * unmounted waits in the outbox, which keeps it when the tab closes.
 */
function unsavedEditors(worktree: WorktreeRef | null, tab: EditorTab): EditorKey[] {
  const { files } = useEditorStateStore.getState();
  return editorKeys(worktree, tab).filter((key) => (files.get(key)?.state ?? "clean") !== "clean");
}

export function hasUnsavedEdits(worktree: WorktreeRef | null, tab: EditorTab): boolean {
  return unsavedEditors(worktree, tab).length > 0;
}

/** Save the tab's edits, over a version on disk they conflict with too. Resolves to whether it did. */
export async function saveEdits(worktree: WorktreeRef | null, tab: EditorTab): Promise<boolean> {
  for (const key of unsavedEditors(worktree, tab)) {
    const editor = useEditorStateStore.getState().files.get(key);
    if (!editor) continue;
    const edit = editor.takePendingEdit?.();
    const content = edit?.content ?? editor.getEditorContent?.() ?? null;
    if (content === null) return false;
    const { server, filePath } = editor;
    if (!(await saveEditorContent(server, filePath, content, worktree, edit?.options, key))) {
      return false;
    }
  }
  return true;
}

/** Give up the tab's edits, so that closing it neither saves nor keeps them. */
export function discardEdits(worktree: WorktreeRef | null, tab: EditorTab): void {
  for (const key of unsavedEditors(worktree, tab)) {
    const store = useEditorStateStore.getState();
    const editor = store.files.get(key);
    if (!editor) continue;
    // Taking them cancels the autosave.
    editor.takePendingEdit?.();
    forgetEditorSave(editor);
    store.acceptDiskVersion(key);
  }
}
