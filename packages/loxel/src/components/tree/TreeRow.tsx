import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { HTMLAttributes, ReactNode } from "react";

import { FileTypeIcon } from "@/lib/file-icons";
import { cn } from "@/lib/utils";

export const TREE_INDENT_BASE = 8;
export const TREE_INDENT_STEP = 16;

export const TREE_PATH_ATTR = "data-tree-path";
/** The row's displayed name, matched by type-ahead. */
export const TREE_NAME_ATTR = "data-tree-name";
/**
 * Marks a group of rows (e.g. Project Files' Drafts, worktree and Others sections). Root rows of
 * different sections are not siblings for keyboard navigation.
 */
export const TREE_SECTION_ATTR = "data-tree-section";

interface TreeRowProps {
  path: string;
  name: string;
  depth: number;
  isDir: boolean;
  isExpanded?: boolean;
  isSelected?: boolean;
  isActive?: boolean;
  isPanelActive?: boolean;
  isLoading?: boolean;

  label?: ReactNode;
  labelClassName?: string;
  trailing?: ReactNode;
  buttonProps?: HTMLAttributes<HTMLButtonElement>;
  buttonClassName?: string;

  onClick?: () => void;
  onDoubleClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}

export function TreeRow({
  path,
  name,
  depth,
  isDir,
  isExpanded,
  isSelected,
  isActive,
  isPanelActive,
  isLoading,
  label,
  labelClassName,
  trailing,
  buttonProps,
  buttonClassName,
  onClick,
  onDoubleClick,
  onContextMenu,
}: TreeRowProps) {
  const indentPx = TREE_INDENT_BASE + depth * TREE_INDENT_STEP;

  return (
    <div className="px-1">
      <button
        {...buttonProps}
        {...{ [TREE_PATH_ATTR]: path, [TREE_NAME_ATTR]: name }}
        {...(isDir ? { "data-tree-dir": "" } : undefined)}
        {...(isDir && isExpanded ? { "data-tree-expanded": "" } : undefined)}
        {...(isSelected ? { "data-tree-selected": "" } : undefined)}
        {...(isActive ? { "data-tree-active": "" } : undefined)}
        data-tree-depth={depth}
        tabIndex={-1}
        aria-current={isActive ? "true" : undefined}
        // Hover is a light tint; the focused row (the keyboard cursor, also set by a click) is a
        // stronger tint with an outline; the active row (the entry shown elsewhere, e.g. in the
        // editor or diff viewer) is solid. Light --primary is pale, so the light theme draws the
        // focused row as an accent outline only, which never reads as a second selected row.
        className={cn(
          "focus:ring-ring/55 dark:focus:ring-ring corner-superellipse flex w-full items-center gap-1.5 rounded-lg py-1 pr-3 text-left text-xs outline-0 focus:ring-1 focus:ring-inset",
          isActive
            ? isPanelActive
              ? "bg-primary hover:bg-primary focus:bg-primary"
              : // A neutral grey: visible on the panel background, unlike --muted.
                "bg-foreground/10 hover:bg-foreground/10 focus:bg-foreground/10"
            : "hover:bg-primary/40 not-dark:focus:hover:bg-primary/40 dark:hover:bg-primary/20 dark:focus:bg-primary/50 not-dark:focus:bg-transparent",
          buttonClassName,
        )}
        style={{ paddingLeft: indentPx, ...buttonProps?.style }}
        onClick={(e) => {
          // Clicking a row makes it the keyboard focus, so arrow keys continue from it. Focus
          // already inside the row (its rename input) stays put.
          if (!e.currentTarget.contains(document.activeElement)) {
            e.currentTarget.focus({ preventScroll: true });
          }
          onClick?.();
        }}
        onDoubleClick={onDoubleClick}
        onContextMenu={onContextMenu}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {isDir ? (
            isExpanded ? (
              <ChevronDownIcon className="text-muted-foreground size-3.5" />
            ) : (
              <ChevronRightIcon className="text-muted-foreground size-3.5" />
            )
          ) : null}
        </span>
        <FileTypeIcon filename={name} isFolder={isDir} className="size-3.5 shrink-0" />
        {label ?? (
          <span
            className={cn("min-w-0 flex-1 truncate", isDir && "text-tree-folder", labelClassName)}
          >
            {name}
          </span>
        )}
        {isLoading && <span className="text-muted-foreground text-[10px]">...</span>}
        {trailing}
      </button>
    </div>
  );
}
