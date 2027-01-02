import type { DockviewPanelApi } from "dockview-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { OpenInMenuItems, isOpenInSupported } from "@/components/menus/OpenInMenuItems";
import { InlineRenameInput } from "@/components/tree";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import {
  canTogglePanelMaximized,
  maximizeGroupLabel,
  togglePanelMaximized,
} from "@/lib/center-maximize";
import { copyToClipboard } from "@/lib/clipboard";
import { focusActiveCenterPanel } from "@/lib/focus-navigation";
import { relativeTo } from "@/lib/project-file-helpers";
import { registerTabRename } from "@/lib/tab-rename";
import { cn } from "@/lib/utils";
import { closeCenterTab } from "@/store/closed-tabs";
import { getCenterApi } from "@/store/tools-bar";

import { TabCloseButton } from "./tab-close-button";

/** Context menu items for file-backed tabs (editor, media). */
export function FileContextMenuItems({
  filename,
  filePath,
  worktreePath,
}: {
  filename: string;
  filePath: string;
  /** When set and filePath is inside the worktree, a "Copy Relative Path" item is shown. */
  worktreePath?: string;
}) {
  const relativePath = worktreePath ? relativeTo(filePath, worktreePath) : undefined;

  return (
    <>
      <ContextMenuItem onClick={() => copyToClipboard(filename, "file name")}>
        Copy File Name
      </ContextMenuItem>
      {relativePath && (
        <ContextMenuItem onClick={() => copyToClipboard(relativePath, "relative path")}>
          Copy Relative Path
        </ContextMenuItem>
      )}
      <ContextMenuItem onClick={() => copyToClipboard(filePath, "absolute path")}>
        Copy Absolute Path
      </ContextMenuItem>
      {isOpenInSupported && <ContextMenuSeparator />}
      <OpenInMenuItems path={filePath} />
    </>
  );
}

/** Maximize or restore the tab's group, and bring the tab to the front when maximizing. */
function MaximizeMenuItem({ api }: { api: DockviewPanelApi }) {
  const panel = getCenterApi()?.getPanel(api.id);
  return (
    <ContextMenuItem
      disabled={!panel || !canTogglePanelMaximized(panel)}
      onClick={() => panel && togglePanelMaximized(panel)}
    >
      {maximizeGroupLabel(api.isMaximized())}
    </ContextMenuItem>
  );
}

/** The panel's title, re-rendering when it changes (`api.setTitle`). */
export function usePanelTitle(api: DockviewPanelApi): string | undefined {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const disposable = api.onDidTitleChange(onChange);
      return () => disposable.dispose();
    },
    [api],
  );
  return useSyncExternalStore(subscribe, () => api.title);
}

/** The dot before the icon of a tab whose file changed on disk in conflict with unsaved edits. */
export function DivergedDot({ title }: { title: string }) {
  return <span className="inline-block size-2 shrink-0 rounded-full bg-yellow-500" title={title} />;
}

/** The dot before the icon of a tab whose last save waits for the server to be reachable. */
export function QueuedDot({ title }: { title: string }) {
  return (
    <span
      className="border-muted-foreground inline-block size-2 shrink-0 rounded-full border"
      title={title}
    />
  );
}

/** Title classes of a tab whose file was deleted from disk. */
export const DELETED_TAB_TITLE_CLASS = "line-through opacity-50";

interface TabProps {
  api: DockviewPanelApi;
  icon: React.ReactNode;
  title: string;
  /** Optional leading content rendered before the icon (e.g. status dots). */
  leading?: React.ReactNode;
  /** Optional trailing content rendered after the title (e.g. action buttons). */
  trailing?: React.ReactNode;
  /** Optional extra context menu items rendered above the standard close actions. */
  contextMenuItems?: React.ReactNode;
  /**
   * Makes the tab renameable: a "Rename" context menu item, double-clicking the title and the
   * Rename Tab action edit the title inline, and this is called with the new, changed, non-empty
   * name. Enter or Escape returns focus to the active panel.
   */
  onRename?: (newName: string) => void;
  onClick?: () => void;
  /** The pointer came over the tab, or pressed it: its panel may be shown next. */
  onApproach?: () => void;
  /** When renaming, initially select only the part before the extension (file names). */
  selectBaseName?: boolean;
  /** Extra classes for the title text (e.g. a deleted-file strikethrough). */
  titleClassName?: string;
  /** Tooltip for the title text. */
  titleTooltip?: string;
}

/**
 * Shared dockview tab layout: optional leading content, icon, truncated title (or an inline
 * rename input), and close button.
 */
export function Tab({
  api,
  icon,
  title,
  leading,
  trailing,
  contextMenuItems,
  onRename,
  onClick,
  onApproach,
  selectBaseName,
  titleClassName,
  titleTooltip,
}: TabProps) {
  const [ctxOpen, setCtxOpen] = useState(false);
  const [ctxPosition, setCtxPosition] = useState({ x: 0, y: 0 });
  const [isRenaming, setIsRenaming] = useState(false);
  const tabRef = useRef<HTMLDivElement>(null);

  // While renaming, keep pointer interaction inside the input. Dockview makes the whole tab
  // draggable, which turns a drag in the input into a tab drag instead of a text selection, and
  // its native pointerdown/click listeners on the tab activate the panel and group (moving focus
  // out of the input, which commits the rename) or float the tab on shift+pointerdown. Those
  // listeners run before React's, so stop the events natively at the input.
  useEffect(() => {
    if (!isRenaming) return;
    const tabElement = tabRef.current?.closest<HTMLElement>(".dv-tab");
    const input = tabRef.current?.querySelector("input");
    const stopPropagation = (e: Event) => e.stopPropagation();
    input?.addEventListener("pointerdown", stopPropagation);
    input?.addEventListener("click", stopPropagation);
    const suspendDrag = tabElement?.getAttribute("draggable") === "true";
    if (suspendDrag) tabElement?.setAttribute("draggable", "false");
    return () => {
      input?.removeEventListener("pointerdown", stopPropagation);
      input?.removeEventListener("click", stopPropagation);
      // Dockview may have reset it meanwhile (its drag-and-drop options changed).
      if (suspendDrag && tabElement?.getAttribute("draggable") === "false") {
        tabElement.setAttribute("draggable", "true");
      }
    };
  }, [isRenaming]);

  const handleFinishRename = useCallback(
    (newName: string) => {
      setIsRenaming(false);
      onRename?.(newName);
    },
    [onRename],
  );

  const handleCancelRename = useCallback(() => setIsRenaming(false), []);

  const isRenameable = onRename !== undefined;
  useEffect(() => {
    if (!isRenameable) return;
    return registerTabRename(api.id, () => setIsRenaming(true));
  }, [api.id, isRenameable]);

  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    setCtxPosition({ x: e.clientX, y: e.clientY });
    setCtxOpen(true);
  }, []);

  const handleClose = useCallback(() => closeCenterTab(api), [api]);

  const handleCloseOthers = useCallback(() => {
    for (const panel of Array.from(api.group.panels)) {
      if (panel.id !== api.id) closeCenterTab(panel.api);
    }
  }, [api]);

  const handleCloseAll = useCallback(() => {
    for (const panel of Array.from(api.group.panels)) {
      closeCenterTab(panel.api);
    }
  }, [api]);

  return (
    <>
      <div
        ref={tabRef}
        className="dv-default-tab"
        onClick={onClick}
        onPointerEnter={onApproach}
        onPointerDown={onApproach}
        onContextMenu={handleContextMenu}
      >
        <div className="dv-default-tab-content flex items-center gap-1.5">
          {leading}
          {icon}
          {isRenaming ? (
            <InlineRenameInput
              currentName={title}
              selectBaseName={selectBaseName}
              className="field-sizing-content max-w-64 min-w-16 flex-none"
              onFinish={handleFinishRename}
              onCancel={handleCancelRename}
              // The active panel, not this tab's: a background tab renamed from its context menu
              // must not be brought to the front.
              onKeyboardExit={focusActiveCenterPanel}
            />
          ) : (
            <span
              className={cn("truncate", titleClassName)}
              title={titleTooltip}
              onDoubleClick={onRename ? () => setIsRenaming(true) : undefined}
            >
              {title}
            </span>
          )}
          {trailing}
        </div>
        <TabCloseButton api={api} />
      </div>
      <ContextMenu open={ctxOpen} onOpenChange={setCtxOpen} position={ctxPosition}>
        {onRename && (
          <>
            <ContextMenuItem onClick={() => setIsRenaming(true)}>Rename</ContextMenuItem>
            <ContextMenuSeparator />
          </>
        )}
        {contextMenuItems}
        {contextMenuItems && <ContextMenuSeparator />}
        <MaximizeMenuItem api={api} />
        <ContextMenuSeparator />
        <ContextMenuItem onClick={handleClose}>Close</ContextMenuItem>
        <ContextMenuItem disabled={api.group.panels.length <= 1} onClick={handleCloseOthers}>
          Close Others
        </ContextMenuItem>
        <ContextMenuItem onClick={handleCloseAll}>Close All</ContextMenuItem>
      </ContextMenu>
    </>
  );
}
