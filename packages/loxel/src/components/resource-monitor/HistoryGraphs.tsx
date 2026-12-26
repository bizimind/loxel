import type { LucideIcon } from "lucide-react";
import { type PointerEvent, useId, useMemo, useState } from "react";

import {
  HISTORY_SAMPLE_MS,
  HISTORY_SLOT_MS,
  type HistoryPoint,
  type HistoryTimeline,
} from "@/api/resource-history-model";
import { formatBytes, formatCpu } from "@/lib/format-usage";
import {
  averageShares,
  columnsOf,
  type GraphColumn,
  runsOf,
  type SharesOf,
  slotsBetween,
  ticksIn,
} from "@/lib/history-graph";
import type { TimeRange } from "@/queries/use-resource-history";

import { RESOURCE_ICONS } from "./ResourceIcon";
import { Dot } from "./UsageSummary";

const HOUR_MS = 60 * 60_000;
const COLUMNS = 288;
const HEIGHT = 56;

interface HistoryGraphsProps {
  history: HistoryTimeline;
  /** The time the graphs show. */
  range: TimeRange;
  /** The part of it the table is about, or null for all. */
  selection: TimeRange | null;
  onSelect: (selection: TimeRange | null) => void;
}

/** CPU and memory over time. Dragging over either selects a stretch of time in both. */
export function HistoryGraphs({ history, ...shared }: HistoryGraphsProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const { cores, memoryTotalBytes, points } = history;
  const shares = useMemo(
    () => ({
      cpu: ({ machineCpu, loxelCpu }: HistoryPoint) =>
        machineCpu === null
          ? null
          : { loxel: Math.min(machineCpu, loxelCpu / cores) / 100, all: machineCpu / 100 },
      memory: ({ machineMemory, loxelMemory }: HistoryPoint) =>
        machineMemory === null
          ? null
          : {
              // Swapped memory counts for Loxel but not for the memory in use.
              loxel: Math.min(machineMemory, loxelMemory) / memoryTotalBytes,
              all: machineMemory / memoryTotalBytes,
            },
    }),
    [cores, memoryTotalBytes],
  );
  const graph = { points, hovered, onHover: setHovered, ...shared };
  return (
    <div className="border-border divide-border grid shrink-0 grid-cols-2 divide-x border-b text-xs">
      <HistoryGraph
        {...graph}
        icon={RESOURCE_ICONS.cpu}
        label="CPU"
        sharesOf={shares.cpu}
        format={(share) => formatCpu(share * 100)}
      />
      <HistoryGraph
        {...graph}
        icon={RESOURCE_ICONS.memory}
        label="Memory"
        sharesOf={shares.memory}
        format={(share) => formatBytes(share * memoryTotalBytes)}
      />
    </div>
  );
}

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
export const formatTime = (at: number) => TIME.format(at);

interface HistoryGraphProps extends Omit<HistoryGraphsProps, "history"> {
  points: readonly HistoryPoint[];
  icon: LucideIcon;
  label: string;
  sharesOf: SharesOf;
  format: (share: number) => string;
  /** The time under the pointer, in either graph. */
  hovered: number | null;
  onHover: (at: number | null) => void;
}

function HistoryGraph({
  points,
  range,
  selection,
  onSelect,
  icon: Icon,
  label,
  sharesOf,
  format,
  hovered,
  onHover,
}: HistoryGraphProps) {
  const hatch = useId();
  /** Where a drag started. */
  const [anchor, setAnchor] = useState<number | null>(null);
  const columns = useMemo(
    () => columnsOf(points, range, COLUMNS, sharesOf),
    [points, range, sharesOf],
  );
  const span = range.to - range.from;
  const percent = (at: number) => ((at - range.from) / span) * 100;
  const timeAt = (e: PointerEvent) => {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    return range.from + Math.min(1, Math.max(0, (e.clientX - left) / width)) * span;
  };

  const hoveredColumn =
    hovered === null
      ? undefined
      : columns[Math.min(COLUMNS - 1, Math.floor(((hovered - range.from) / span) * COLUMNS))];
  const shown =
    hovered === null ? averageShares(points, selection ?? range, sharesOf) : hoveredColumn;
  const step = span > 12 * HOUR_MS ? 6 * HOUR_MS : span > 2 * HOUR_MS ? HOUR_MS : HOUR_MS / 4;

  return (
    <div className="flex min-w-0 flex-col px-5 pt-3 pb-2">
      <div className="mb-2 flex items-baseline gap-4 whitespace-nowrap tabular-nums">
        <span className="text-foreground mr-auto flex items-baseline gap-1.5 font-medium">
          <Icon className="text-muted-foreground size-3.5 shrink-0 self-center" aria-hidden />
          {label}
          <span className="text-muted-foreground font-normal">
            {hovered === null ? "average" : formatTime(hovered)}
          </span>
        </span>
        {shown ? (
          <>
            <Reading className="bg-link" name="Loxel" value={format(shown.loxel)} />
            <Reading className="bg-foreground/30" name="Total" value={format(shown.all)} />
          </>
        ) : (
          <span className="text-muted-foreground">Not recorded</span>
        )}
      </div>
      <div
        className="relative cursor-crosshair touch-none select-none"
        style={{ height: HEIGHT }}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setAnchor(timeAt(e));
          onSelect(null);
        }}
        onPointerMove={(e) => {
          const at = timeAt(e);
          onHover(at);
          if (anchor === null) return;
          const { width } = e.currentTarget.getBoundingClientRect();
          // A click that moves a little is not a drag.
          if ((Math.abs(at - anchor) / span) * width >= 3)
            onSelect(slotsBetween(anchor, at, range));
        }}
        onPointerUp={() => setAnchor(null)}
        onPointerCancel={() => setAnchor(null)}
        onPointerLeave={() => onHover(null)}
      >
        <svg
          role="img"
          aria-label={`${label} over time`}
          className="absolute inset-0 size-full overflow-hidden rounded-sm"
          viewBox={`0 0 ${COLUMNS} 1`}
          preserveAspectRatio="none"
        >
          <rect width={COLUMNS} height={1} className="fill-foreground/5" />
          {runsOf(columns).map(({ start, columns: run }) => (
            <g key={start} transform={`translate(${start} 0)`}>
              <path d={area(run, "all")} className="fill-foreground/25" />
              <path d={area(run, "loxel")} className="fill-link" />
              <path
                d={line(run, "peak")}
                fill="none"
                className="stroke-foreground/45"
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          ))}
        </svg>
        <Gaps
          columns={columns}
          openColumns={Math.ceil(((HISTORY_SLOT_MS + HISTORY_SAMPLE_MS) / span) * COLUMNS)}
          id={hatch}
        />
        {ticksIn(range, step).map((at) => (
          <span
            key={at}
            aria-hidden
            className="border-foreground/10 pointer-events-none absolute inset-y-0 border-l"
            style={{ left: `${percent(at)}%` }}
          />
        ))}
        {selection && (
          <>
            <span
              aria-hidden
              className="bg-popover/70 pointer-events-none absolute inset-y-0 left-0"
              style={{ width: `${percent(selection.from)}%` }}
            />
            <span
              aria-hidden
              className="bg-popover/70 pointer-events-none absolute inset-y-0 right-0"
              style={{ width: `${100 - percent(selection.to)}%` }}
            />
            <span
              aria-hidden
              className="border-link pointer-events-none absolute -inset-y-0.5 rounded-sm border"
              style={{
                left: `${percent(selection.from)}%`,
                width: `${percent(selection.to) - percent(selection.from)}%`,
              }}
            />
          </>
        )}
        {hovered !== null && (
          <span
            aria-hidden
            className="border-foreground/60 pointer-events-none absolute inset-y-0 border-l"
            style={{ left: `${percent(hovered)}%` }}
          />
        )}
      </div>
      <div
        className="text-muted-foreground relative mt-1 h-3.5 text-[10px] tabular-nums"
        aria-hidden
      >
        {ticksIn(range, step)
          // The label of one at the edge would be cut off.
          .filter((at) => percent(at) > 6 && percent(at) < 94)
          .map((at) => (
            <span
              key={at}
              className="absolute -translate-x-1/2 whitespace-nowrap"
              style={{ left: `${percent(at)}%` }}
            >
              {formatTime(at)}
            </span>
          ))}
      </div>
    </div>
  );
}

function Reading({ className, name, value }: { className: string; name: string; value: string }) {
  return (
    <span className="text-muted-foreground">
      <Dot className={className} />
      {name} <span className="text-foreground">{value}</span>
    </span>
  );
}

interface GapsProps {
  columns: readonly (GraphColumn | null)[];
  /** The slot and the sample being recorded. What is still to come of them is not a gap. */
  openColumns: number;
  id: string;
}

/** Hatches the time in which nothing was recorded, so that it does not look like no use. */
function Gaps({ columns, openColumns, id }: GapsProps) {
  const gaps = runsOf(
    columns.map((column) => (column ? null : { loxel: 0, all: 0, peak: 0 })),
  ).filter(({ start, columns: gap }) => start + gap.length < COLUMNS || gap.length > openColumns);
  if (gaps.length === 0) return null;
  return (
    <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden>
      <defs>
        <pattern
          id={id}
          width={6}
          height={6}
          patternUnits="userSpaceOnUse"
          patternTransform="rotate(45)"
        >
          <line y2={6} className="stroke-foreground/15" strokeWidth={2} />
        </pattern>
      </defs>
      {gaps.map(({ start, columns: gap }) => (
        <rect
          key={start}
          x={`${(start / COLUMNS) * 100}%`}
          width={`${(gap.length / COLUMNS) * 100}%`}
          height="100%"
          fill={`url(#${id})`}
        />
      ))}
    </svg>
  );
}

const y = (share: number) => (1 - Math.min(1, share)).toFixed(4);

/** The outline of `run` in steps, one unit wide each. */
function line(run: readonly GraphColumn[], value: keyof GraphColumn): string {
  return run
    .map((column, index) => `${index === 0 ? "M0" : "L" + index} ${y(column[value])}H${index + 1}`)
    .join("");
}

function area(run: readonly GraphColumn[], value: keyof GraphColumn): string {
  return `${line(run, value)}V1H0Z`;
}
