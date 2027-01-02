/** The question asked before `loxel tabs close` or the Resource Monitor closes a tab. */
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { Button } from "@/components/ui/button";
import { DialogShell } from "@/components/ui/dialog-shell";
import { useEditorStateStore } from "@/store/editor-state";

export type CloseTabsAnswer = "close" | "save" | "discard" | "cancel";

export interface CloseTabsQuestion {
  /** The worktree's folder name. */
  worktree: string;
  /** What closing the tab means, in place of saying that a command asked for it. */
  message?: (isUnsaved: boolean) => string;
  tabs: Array<{ title: string; isTerminal: boolean; isUnsaved: () => boolean }>;
}

interface PendingQuestion extends CloseTabsQuestion {
  id: string;
  resolve: (answer: CloseTabsAnswer) => void;
}

const useQuestions = create<{ questions: PendingQuestion[] }>(() => ({ questions: [] }));

/**
 * Ask whether to close `tabs`: `save` or `discard` when some have unsaved changes, else `close`.
 * Several questions are shown one after the other.
 */
export function askToCloseTabs(question: CloseTabsQuestion): Promise<CloseTabsAnswer> {
  const { promise, resolve } = Promise.withResolvers<CloseTabsAnswer>();
  const pending = { ...question, id: crypto.randomUUID(), resolve };
  useQuestions.setState(({ questions }) => ({ questions: [...questions, pending] }));
  return promise;
}

/** Renders the question of `askToCloseTabs`. Mount once, at the app root. */
export function CloseTabsDialogHost() {
  const question = useQuestions((s) => s.questions[0]);
  return question ? <CloseTabsDialog key={question.id} question={question} /> : null;
}

function CloseTabsDialog({ question }: { question: PendingQuestion }) {
  const { worktree, message, tabs } = question;
  const [open, setOpen] = useState(true);
  const isAnswered = useRef(false);

  const answer = (value: CloseTabsAnswer) => {
    if (isAnswered.current) return;
    isAnswered.current = true;
    // Closed before the tabs are, so the keyboard is back where it was when they close.
    flushSync(() => setOpen(false));
    useQuestions.setState(({ questions }) => ({
      questions: questions.filter(({ id }) => id !== question.id),
    }));
    question.resolve(value);
  };

  const [only] = tabs;
  const title = only && tabs.length === 1 ? `Close "${only.title}"?` : `Close ${tabs.length} tabs?`;
  // Kept current: a tab shown for the question only reports its edits once its editor is ready.
  const unsaved = useEditorStateStore(useShallow(() => tabs.map((tab) => tab.isUnsaved())));
  const isUnsaved = unsaved.includes(true);
  // Cancel comes first, so it has the focus: a key pressed as the dialog opens closes nothing.
  return (
    <DialogShell open={open} onCancel={() => answer("cancel")} className="w-96">
      <div className="px-4 pt-4 pb-2">
        <h3 className="text-foreground text-sm font-medium break-words">{title}</h3>
        <div className="text-muted-foreground mt-1 space-y-2 text-xs leading-relaxed">
          <p>
            {message?.(isUnsaved) ??
              `A command asked to close ${tabs.length === 1 ? "this tab" : "these tabs"} in ${worktree}.`}
          </p>
          {!message && (tabs.length > 1 || isUnsaved) && (
            <ul className="max-h-48 list-disc overflow-y-auto pl-4 break-words">
              {tabs.map((tab, index) => (
                <li key={index}>
                  {tab.title}
                  {unsaved[index] && " (unsaved changes)"}
                </li>
              ))}
            </ul>
          )}
          {!message && tabs.some((tab) => tab.isTerminal) && (
            <p>Closing a terminal ends anything running in it.</p>
          )}
        </div>
      </div>
      <div className="flex items-center justify-end gap-2 px-4 py-3">
        <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => answer("cancel")}>
          Cancel
        </Button>
        {isUnsaved ? (
          <>
            <Button
              variant="destructive"
              size="sm"
              className="h-7 text-xs"
              onClick={() => answer("discard")}
            >
              Discard and Close
            </Button>
            <Button size="sm" className="h-7 text-xs" onClick={() => answer("save")}>
              Save and Close
            </Button>
          </>
        ) : (
          <Button size="sm" className="h-7 text-xs" onClick={() => answer("close")}>
            Close
          </Button>
        )}
      </div>
    </DialogShell>
  );
}
