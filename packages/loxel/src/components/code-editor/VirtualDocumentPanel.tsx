import type { DockviewPanelApi } from "dockview-react";
import type { editor as monacoEditor } from "monaco-editor";
import * as monaco from "monaco-editor";
import { useCallback, useEffect, useRef, useState } from "react";

import { caretOptionsFor, trackCaretRow } from "@/components/code-editor/caret-row";
import { EditorBanner } from "@/components/editor/EditorBanner";
import { showToast } from "@/components/ui/toast";
import { codeFontOptions, useCodeFontOptions } from "@/hooks/useCodeFontOptions";
import { inlayHintsOption, useInlayHintsOption } from "@/hooks/useInlayHintsOption";
import { usePanelFocusHandler } from "@/hooks/usePanelFocusHandler";
import { CODE_EDITOR_OPTIONS } from "@/lib/code-editor-options";
import { detectIndentation } from "@/lib/detect-indentation";
import { isPanelFocusHeld } from "@/lib/focus-hold";
import { frontendLog } from "@/lib/frontend-logger";
import { getMonacoThemeName } from "@/lib/monaco-theme";
import { notifyPanelReady } from "@/lib/panel-focus";
import {
  VIRTUAL_DOCUMENT_READ_ONLY_MESSAGE,
  virtualDocumentConnection,
  virtualDocumentFileName,
} from "@/lib/virtual-documents";
import { resolveIndentation, useSettingsStore } from "@/store/settings-store";
import { useUIStore } from "@/store/ui";

const log = frontendLog.child("ui");

/** Whether the tabs restored together have said why they closed, once for all of them. */
let restoredTabsNoticeShown = false;

function noticeRestoredTabClosed(): void {
  if (restoredTabsNoticeShown) return;
  restoredTabsNoticeShown = true;
  queueMicrotask(() => {
    restoredTabsNoticeShown = false;
  });
  showToast(
    "Library source tabs close when their language server session ends. Go to the definition again to reopen one.",
    "info",
  );
}

interface VirtualDocumentPanelProps {
  /** The document's URI, in Monaco's canonical form. */
  uri: string;
  /** The connection the tab opened on: the tab ends with it (see `virtual-documents.ts`). */
  connectionId: string;
  line?: number;
  column?: number;
  panelApi: DockviewPanelApi;
}

function reveal(
  editor: monacoEditor.IStandaloneCodeEditor,
  panelApi: DockviewPanelApi,
  line: number,
  column = 1,
): void {
  editor.revealLineInCenter(line);
  editor.setPosition({ lineNumber: line, column });
  // Not while focus is held for the user (an agent's command brought the tab up)
  if (!isPanelFocusHeld()) editor.focus();
  // A one-time jump: the same jump asked for again would change no prop and do nothing.
  panelApi.updateParameters({ line: undefined, column: undefined });
}

/**
 * A read-only document a language server holds, such as a library's source: it has no file on disk,
 * so nothing here saves, watches or formats. Its model is synced to the server like an editor tab's,
 * which is what gives it hover, go to definition and symbols. The tab lasts as long as the connection
 * it opened on, so a tab restored after that, by a reload or a worktree switch, closes itself.
 */
export function VirtualDocumentPanel({
  uri,
  connectionId,
  line,
  column,
  panelApi,
}: VirtualDocumentPanelProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<monacoEditor.IStandaloneCodeEditor | null>(null);
  const locationRef = useRef({ line, column });
  locationRef.current = { line, column };
  const closedRef = useRef(false);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const darkMode = useUIStore((s) => s.darkMode);

  useInlayHintsOption(editorRef);
  useCodeFontOptions(editorRef);
  usePanelFocusHandler(
    panelApi,
    useCallback(() => editorRef.current?.focus(), []),
  );

  useEffect(() => {
    const close = () => {
      if (closedRef.current) return;
      closedRef.current = true;
      panelApi.close();
    };
    const connection = virtualDocumentConnection(uri);
    if (connection?.id !== connectionId) {
      noticeRestoredTabClosed();
      close();
      return;
    }
    const closed = connection.onDidClose(close);
    return () => closed.dispose();
  }, [uri, connectionId, panelApi]);

  useEffect(() => {
    const connection = virtualDocumentConnection(uri);
    const container = containerRef.current;
    if (connection?.id !== connectionId || !container) return;
    const tokens = new monaco.CancellationTokenSource();
    let revealFrame: number | undefined;
    let editor: monacoEditor.IStandaloneCodeEditor | undefined;
    let model: monacoEditor.ITextModel | undefined;
    let caretRow: monaco.IDisposable | undefined;

    connection.read(uri, tokens.token).then(
      (text) => {
        if (tokens.token.isCancellationRequested) return;
        setLoadError(false);
        const parsed = monaco.Uri.parse(uri);
        model =
          monaco.editor.getModel(parsed) ??
          monaco.editor.createModel(text, connection.languageId, parsed);
        const { darkMode } = useUIStore.getState();
        editor = monaco.editor.create(container, {
          ...CODE_EDITOR_OPTIONS,
          ...caretOptionsFor(darkMode),
          inlayHints: inlayHintsOption(),
          ...codeFontOptions(),
          model,
          theme: getMonacoThemeName(darkMode),
          readOnly: true,
          readOnlyMessage: { value: VIRTUAL_DOCUMENT_READ_ONLY_MESSAGE },
        });
        editorRef.current = editor;
        caretRow = trackCaretRow(editor);
        // A request for focus made before the editor existed waits for it.
        notifyPanelReady(panelApi.id);
        // After `create`: the first editor flips the global `detectIndentation`, which resets models.
        model.updateOptions(
          resolveIndentation(useSettingsStore.getState().editor, virtualDocumentFileName(uri), {
            language: connection.languageId,
            editorConfig: {},
            detected: detectIndentation(text),
          }).indentation,
        );
        const { line: target, column: targetColumn } = locationRef.current;
        if (target) {
          revealFrame = requestAnimationFrame(() => {
            if (editor) reveal(editor, panelApi, target, targetColumn);
          });
        }
      },
      (error: unknown) => {
        if (tokens.token.isCancellationRequested) return;
        log.warn("A language server could not provide a read-only document", { error });
        setLoadError(true);
      },
    );

    return () => {
      tokens.cancel();
      tokens.dispose();
      if (revealFrame !== undefined) cancelAnimationFrame(revealFrame);
      editorRef.current = null;
      caretRow?.dispose();
      editor?.dispose();
      model?.dispose();
    };
  }, [uri, connectionId, attempt, panelApi]);

  // Going to another place in a document whose tab is already open.
  useEffect(() => {
    if (editorRef.current && line) reveal(editorRef.current, panelApi, line, column);
  }, [line, column, panelApi]);

  useEffect(() => {
    monaco.editor.setTheme(getMonacoThemeName(darkMode));
    editorRef.current?.updateOptions(caretOptionsFor(darkMode));
  }, [darkMode]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {loadError && (
        <EditorBanner
          tone="danger"
          message="The language server could not provide this source."
          actions={[{ label: "Retry", onClick: () => setAttempt((n) => n + 1) }]}
        />
      )}
      {/* The margin keeps the scrollbar clear of the card's rounded corners, as the editor's does */}
      <div ref={containerRef} className="my-1 mr-1 min-h-0 min-w-0 flex-1 overflow-hidden" />
    </div>
  );
}
