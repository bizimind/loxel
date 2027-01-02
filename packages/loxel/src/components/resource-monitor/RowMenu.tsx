import {
  ArrowRightIcon,
  CopyIcon,
  OctagonPauseIcon,
  PlayIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";

import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { copyToClipboard } from "@/lib/clipboard";
import type { Resource, ResourceNode, RevealTarget } from "@/lib/resource-tree";

import { type StopKind, stopKind } from "./resource-actions";
import { statsText } from "./ResourceTable";

export interface RowMenuState {
  node: ResourceNode;
  x: number;
  y: number;
  /** The dialog the row is in. The menu must be inside it. */
  dialog: HTMLElement | null;
}

interface RowMenuProps {
  menu: RowMenuState;
  /** The resources to copy the numbers of: those the table shows. */
  resources: readonly Resource[];
  onClose: () => void;
  onReveal: (target: RevealTarget) => void;
  onSetFrozen: (node: ResourceNode, isFrozen: boolean) => void;
  onStop: (node: ResourceNode, kind: StopKind) => void;
}

/**
 * What can be done with a row, on a right-click. Every row has the same items, so each is always in
 * the same place. Those that do not apply to the row are disabled. Only language servers have one
 * more, to restart them.
 */
export function RowMenu({
  menu: { node, x, y, dialog },
  resources,
  onClose,
  onReveal,
  onSetFrozen,
  onStop,
}: RowMenuProps) {
  const { target, pid, command } = node;
  const stop = stopKind(node);
  const stats = statsText(node, resources);
  const canResume = node.terminalId !== undefined && node.isFrozen;
  return (
    <ContextMenu
      open
      onOpenChange={(open) => !open && onClose()}
      position={{ x, y }}
      container={dialog}
    >
      <ContextMenuItem disabled={!target} onClick={() => target && onReveal(target)}>
        <ArrowRightIcon />
        Reveal
      </ContextMenuItem>
      <ContextMenuItem
        disabled={node.terminalId === undefined}
        onClick={() => onSetFrozen(node, !node.isFrozen)}
      >
        {canResume ? <PlayIcon /> : <OctagonPauseIcon />}
        {canResume ? "Resume" : "Freeze"}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <CopyItem what="Name" text={node.label} />
      <CopyItem what="Stats" text={stats} />
      <CopyItem what="Process ID" text={pid?.toString()} />
      <CopyItem what="Command" text={command} />
      <ContextMenuSeparator />
      {stop === "restart" && (
        <ContextMenuItem onClick={() => onStop(node, stop)}>
          <RotateCwIcon />
          Restart Language Server…
        </ContextMenuItem>
      )}
      <ContextMenuItem
        disabled={stop === null || stop === "restart"}
        variant="destructive"
        onClick={() => stop && onStop(node, stop)}
      >
        <XIcon />
        Close…
      </ContextMenuItem>
    </ContextMenu>
  );
}

/** Copies `text`. Disabled if the row has none. */
function CopyItem({ what, text }: { what: string; text: string | null | undefined }) {
  return (
    <ContextMenuItem
      disabled={!text}
      onClick={() => text && copyToClipboard(text, what.toLowerCase())}
    >
      <CopyIcon />
      Copy {what}
    </ContextMenuItem>
  );
}
