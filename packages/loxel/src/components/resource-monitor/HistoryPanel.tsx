import { useMemo, useState } from "react";

import type { HistoryTimeline, HistoryUsageRow } from "@/api/resource-history-model";
import { partWithin, rangeUntil } from "@/lib/history-graph";
import { cn } from "@/lib/utils";
import {
  type TimeRange,
  useResourceHistory,
  useResourceHistoryUsage,
} from "@/queries/use-resource-history";

import { DEFAULT_RANGE, HistoryBar, type RangeMs } from "./HistoryBar";
import { HistoryGraphs } from "./HistoryGraphs";

interface HistoryView {
  timeline: HistoryTimeline | undefined;
  rangeMs: RangeMs;
  setRangeMs: (ms: RangeMs) => void;
  range: TimeRange;
  selection: TimeRange | null;
  select: (selection: TimeRange | null) => void;
  /** What ran in the selected time, or in all that is shown. Undefined until it is loaded. */
  rows: readonly HistoryUsageRow[] | undefined;
}

/** The time the history shows, and its data. Loads nothing unless `enabled`. */
export function useHistoryView(enabled: boolean): HistoryView {
  const [rangeMs, setRangeMs] = useState<RangeMs>(DEFAULT_RANGE);
  const [selected, select] = useState<TimeRange | null>(null);
  const { data: timeline, dataUpdatedAt } = useResourceHistory(enabled);
  // Moves on with each refresh.
  const range = useMemo(
    () => rangeUntil(dataUpdatedAt || Date.now(), rangeMs),
    [dataUpdatedAt, rangeMs],
  );
  const selection = useMemo(() => selected && partWithin(selected, range), [selected, range]);
  const { data } = useResourceHistoryUsage(selection ?? range, enabled);
  return {
    timeline,
    rangeMs,
    setRangeMs: (ms) => {
      setRangeMs(ms);
      select(null);
    },
    range,
    selection,
    select,
    rows: data?.rows,
  };
}

/** The bar that says which time the table above it is about, and the graphs to choose it from. */
export function HistoryPanel({ view, boxed = false }: { view: HistoryView; boxed?: boolean }) {
  const { timeline, range, rangeMs, setRangeMs, selection, select } = view;
  return (
    <div
      className={cn(
        "border-border mt-auto shrink-0",
        // In the app panel, a box like the table's above it; in the dialog, its footer
        boxed ? "mx-5 mb-3 overflow-hidden rounded-md border" : "border-t",
      )}
    >
      <HistoryBar
        rangeMs={rangeMs}
        onRange={setRangeMs}
        selection={selection}
        onClear={() => select(null)}
      />
      {timeline && (
        <HistoryGraphs history={timeline} range={range} selection={selection} onSelect={select} />
      )}
    </div>
  );
}
