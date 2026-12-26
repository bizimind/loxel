import {
  ArrowRightIcon,
  CopyIcon,
  type LucideIcon,
  OctagonPauseIcon,
  PlayIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";

import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { copyToClipboard } from "@/lib/clipboard";
import type { MonitorTab, ResourceNode } from "@/lib/resource-tree";

import { STOP_LABELS, type StopKind, stopKind } from "./resource-actions";

const STOP_ICONS: Record<StopKind, LucideIcon> = {
  end: XIcon,
  close: XIcon,
  restart: RotateCwIcon,
};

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
  onSetFrozen: (node: ResourceNode, isFrozen: boolean) => void;
  onStop: (node: ResourceNode, kind: StopKind) => void;
}

/** Whether there is anything to do with the row. Projects and worktrees have no menu. */
export function hasRowMenu(node: ResourceNode): boolean {
  return node.tab !== undefined || node.terminalId !== undefined || stopKind(node) !== null;
}

/** What can be done with a row, on a right-click. */
export function RowMenu({
  menu: { node, x, y, dialog },
  onClose,
  onShowTab,
  onSetFrozen,
  onStop,
}: RowMenuProps) {
  const { tab, command, processes } = node;
  const stop = stopKind(node);
  const StopIcon = stop && STOP_ICONS[stop];
  const pid = processes?.length === 1 ? processes[0]?.pid : undefined;
  return (
    <ContextMenu
      open
      onOpenChange={(open) => !open && onClose()}
      position={{ x, y }}
      container={dialog}
    >
      {tab && (
        <ContextMenuItem onClick={() => onShowTab(tab)}>
          <ArrowRightIcon />
          Go to Tab
        </ContextMenuItem>
      )}
      {node.terminalId !== undefined && (
        <ContextMenuItem onClick={() => onSetFrozen(node, !node.isFrozen)}>
          {node.isFrozen ? <PlayIcon /> : <OctagonPauseIcon />}
          {node.isFrozen ? "Resume" : "Freeze"}
        </ContextMenuItem>
      )}
      {pid !== undefined && (
        <>
          <ContextMenuItem onClick={() => copyToClipboard(String(pid), "process ID")}>
            <CopyIcon />
            Copy Process ID
          </ContextMenuItem>
          {command && (
            <ContextMenuItem onClick={() => copyToClipboard(command, "command")}>
              <CopyIcon />
              Copy Command
            </ContextMenuItem>
          )}
        </>
      )}
      {stop && StopIcon && (
        <>
          {(tab || pid !== undefined) && <ContextMenuSeparator />}
          <ContextMenuItem
            variant={stop === "restart" ? "default" : "destructive"}
            onClick={() => onStop(node, stop)}
          >
            <StopIcon />
            {STOP_LABELS[stop]}…
          </ContextMenuItem>
        </>
      )}
    </ContextMenu>
  );
}
