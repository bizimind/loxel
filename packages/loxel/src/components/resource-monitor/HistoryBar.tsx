import { EllipsisIcon, HistoryIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { requestConfirmation } from "@/components/ui/confirm-dialog-host";
import { ContextMenu, ContextMenuItem } from "@/components/ui/context-menu";
import type { TimeRange } from "@/queries/use-resource-history";
import { useSettingsStore } from "@/store/settings-store";

import { formatTime } from "./HistoryGraphs";
import { Segments } from "./Segments";

const HOUR_MS = 60 * 60_000;
const RANGES = [
  { id: HOUR_MS, label: "1 h" },
  { id: 6 * HOUR_MS, label: "6 h" },
  { id: 24 * HOUR_MS, label: "24 h" },
] as const;
export type RangeMs = (typeof RANGES)[number]["id"];
export const DEFAULT_RANGE: RangeMs = 24 * HOUR_MS;

function lengthOf({ from, to }: TimeRange): string {
  const minutes = Math.round((to - from) / 60_000);
  const [hours, rest] = [Math.floor(minutes / 60), minutes % 60];
  return [hours > 0 && `${hours} h`, rest > 0 && `${rest} min`].filter(Boolean).join(" ");
}

const isToday = (at: number) => new Date(at).toDateString() === new Date().toDateString();

interface HistoryBarProps {
  rangeMs: RangeMs;
  onRange: (ms: RangeMs) => void;
  selection: TimeRange | null;
  onClear: () => void;
}

/** Says which time the table is about, and changes it. */
export function HistoryBar({ rangeMs, onRange, selection, onClear }: HistoryBarProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; dialog: HTMLElement | null } | null>(
    null,
  );
  return (
    <div className="border-border flex h-10 shrink-0 items-center gap-2 border-b px-5 text-xs">
      {selection ? (
        <>
          <span className="tabular-nums">
            {isToday(selection.from) ? "" : "Yesterday "}
            {formatTime(selection.from)} – {formatTime(selection.to)}
          </span>
          <span className="text-muted-foreground">{lengthOf(selection)}</span>
          <Button variant="ghost" size="xs" onClick={onClear}>
            <XIcon />
            Clear
          </Button>
        </>
      ) : (
        <span className="text-muted-foreground">
          Drag over a graph to see what ran at that time.
        </span>
      )}
      <div className="ml-auto flex items-center gap-1">
        <Segments label="Time shown" options={RANGES} value={rangeMs} onChange={onRange} />
        <Button
          variant="ghost"
          size="xs"
          aria-label="History options"
          aria-haspopup="menu"
          onClick={(e) => {
            const { left, bottom } = e.currentTarget.getBoundingClientRect();
            setMenu({ x: left, y: bottom + 4, dialog: e.currentTarget.closest("dialog") });
          }}
        >
          <EllipsisIcon />
        </Button>
      </div>
      {menu && (
        <ContextMenu
          open
          onOpenChange={(open) => !open && setMenu(null)}
          position={menu}
          container={menu.dialog}
        >
          <ContextMenuItem variant="destructive" onClick={() => void turnOff()}>
            Turn Off History…
          </ContextMenuItem>
        </ContextMenu>
      )}
    </div>
  );
}

/** Ask, then stop recording, which also deletes what was kept. */
async function turnOff(): Promise<void> {
  const confirmed = await requestConfirmation({
    title: "Turn off history?",
    description: "Loxel stops recording, and deletes what it recorded in the last 24 hours.",
    confirmLabel: "Turn Off",
    destructive: true,
  });
  if (confirmed) useSettingsStore.getState().setResourceHistory(false);
}

/** Shown in place of the history while it is turned off. */
export function HistoryOff() {
  const setEnabled = useSettingsStore((s) => s.setResourceHistory);
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-xs">
      <HistoryIcon className="text-muted-foreground size-6" aria-hidden />
      <p className="text-foreground text-sm font-medium">History is off</p>
      <p className="text-muted-foreground max-w-sm">
        Loxel can record the CPU and memory of each worktree and terminal, so you can see later what
        slowed your computer down. It keeps the last 24 hours, on this computer only.
      </p>
      <Button size="xs" onClick={() => setEnabled(true)}>
        Turn On
      </Button>
    </div>
  );
}
