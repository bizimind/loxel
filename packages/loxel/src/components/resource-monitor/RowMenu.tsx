import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { copyToClipboard } from "@/lib/clipboard";
import type { MonitorTab, ResourceNode } from "@/lib/resource-tree";

import { STOP_LABELS, type StopKind, stopKind } from "./resource-actions";

export interface RowMenuState {
  node: ResourceNode;
  x: number;
  y: number;
  /** The dialog the row is in. The menu must be inside it. */
  dialog: HTMLElement | null;
}

interface RowMenuProps {
  menu: RowMenuState;
  onClose: () => void;
  onShowTab: (tab: MonitorTab) => void;
  onStop: (node: ResourceNode, kind: StopKind) => void;
}

/** Whether there is anything to do with the row. Projects and worktrees have no menu. */
export function hasRowMenu(node: ResourceNode): boolean {
  return node.tab !== undefined || stopKind(node) !== null;
}

/** What can be done with a row, on a right-click. */
export function RowMenu({
  menu: { node, x, y, dialog },
  onClose,
  onShowTab,
  onStop,
}: RowMenuProps) {
  const { tab, command, processes } = node;
  const stop = stopKind(node);
  const pid = processes?.length === 1 ? processes[0]?.pid : undefined;
  return (
    <ContextMenu
      open
      onOpenChange={(open) => !open && onClose()}
      position={{ x, y }}
      container={dialog}
    >
      {tab && <ContextMenuItem onClick={() => onShowTab(tab)}>Go to Tab</ContextMenuItem>}
      {pid !== undefined && (
        <>
          <ContextMenuItem onClick={() => copyToClipboard(String(pid), "process ID")}>
            Copy Process ID
          </ContextMenuItem>
          {command && (
            <ContextMenuItem onClick={() => copyToClipboard(command, "command")}>
              Copy Command
            </ContextMenuItem>
          )}
        </>
      )}
      {stop && (
        <>
          {(tab || pid !== undefined) && <ContextMenuSeparator />}
          <ContextMenuItem
            variant={stop === "restart" ? "default" : "destructive"}
            onClick={() => onStop(node, stop)}
          >
            {STOP_LABELS[stop]}…
          </ContextMenuItem>
        </>
      )}
    </ContextMenu>
  );
}
