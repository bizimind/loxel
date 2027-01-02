import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

import type { MachineUsage } from "@/api/resource-usage-model";
import { formatBytes, formatCpu } from "@/lib/format-usage";
import type { Usage } from "@/lib/resource-tree";
import { cn } from "@/lib/utils";

import { RESOURCE_ICONS } from "./ResourceIcon";

interface UsageSummaryProps {
  /** Loxel and everything it runs. CPU is in percent of one core. */
  loxel: Usage;
  machine: MachineUsage;
  /** A box of its own (the app panel) rather than a footer along the bottom (the dialog). */
  boxed?: boolean;
}

/** The use of the whole computer, and Loxel's share of it. */
export function UsageSummary({ loxel, machine, boxed = false }: UsageSummaryProps) {
  const { cpuPercent, cores, memoryUsedBytes, memoryTotalBytes, swapUsedBytes } = machine;
  const loxelCpu = (loxel.cpu ?? 0) / cores;
  return (
    <div
      className={cn(
        "border-border divide-border mt-auto grid shrink-0 cursor-default grid-cols-2 divide-x text-xs select-none",
        // In the app panel, a box like the table's above it; in the dialog, its footer
        boxed ? "mx-5 mb-3 rounded-md border" : "border-t",
      )}
    >
      <Meter
        icon={RESOURCE_ICONS.cpu}
        label="CPU"
        value={cpuPercent === null ? "…" : `${Math.round(cpuPercent)}%`}
        limit={`${cores} cores`}
        loxel={loxelCpu / 100}
        used={(cpuPercent ?? 0) / 100}
        loxelValue={loxel.cpu === null ? "…" : formatCpu(loxelCpu)}
        loxelTitle={`${formatCpu(loxel.cpu ?? 0)} of one core, as in the table`}
      />
      <Meter
        icon={RESOURCE_ICONS.memory}
        label="Memory"
        value={memoryUsedBytes === null ? "…" : formatBytes(memoryUsedBytes)}
        limit={formatBytes(memoryTotalBytes)}
        loxel={loxel.memory / memoryTotalBytes}
        used={(memoryUsedBytes ?? 0) / memoryTotalBytes}
        loxelValue={formatBytes(loxel.memory)}
        loxelTitle="Includes compressed and swapped memory"
      >
        {swapUsedBytes ? <span className="ml-auto">Swap {formatBytes(swapUsedBytes)}</span> : null}
      </Meter>
    </div>
  );
}

interface MeterProps {
  icon: LucideIcon;
  label: string;
  value: string;
  limit: string;
  /** Shares of the whole bar, from 0 to 1. `used` includes Loxel. */
  loxel: number;
  used: number;
  loxelValue: string;
  loxelTitle: string;
  children?: ReactNode;
}

function Meter({
  icon: Icon,
  label,
  value,
  limit,
  loxel,
  used,
  loxelValue,
  loxelTitle,
  children,
}: MeterProps) {
  const usedShare = Math.min(1, used);
  // Swapped memory counts for Loxel but not for the memory in use.
  const loxelShare = Math.min(usedShare, loxel);
  return (
    <div className="flex flex-col gap-1.5 px-5 py-3">
      <div className="flex items-baseline justify-between tabular-nums">
        <span className="text-foreground flex items-baseline gap-1.5 font-medium">
          <Icon className="text-muted-foreground size-3.5 shrink-0 self-center" aria-hidden />
          {label}
        </span>
        <span className="text-muted-foreground">
          <span className="text-foreground text-sm font-medium">{value}</span> of {limit}
        </span>
      </div>
      <div className="bg-foreground/8 flex h-1.5 overflow-hidden rounded-full" aria-hidden>
        <span className="bg-link" style={{ width: `${loxelShare * 100}%` }} />
        <span
          className="bg-foreground/30"
          style={{ width: `${(usedShare - loxelShare) * 100}%` }}
        />
      </div>
      <div className="text-muted-foreground flex items-center gap-4 tabular-nums">
        <span title={loxelTitle}>
          <Dot className="bg-link" />
          Loxel <span className="text-foreground">{loxelValue}</span>
        </span>
        <span>
          <Dot className="bg-foreground/30" />
          Other apps
        </span>
        {children}
      </div>
    </div>
  );
}

export function Dot({ className }: { className: string }) {
  return <span aria-hidden className={cn("mr-1.5 inline-block size-2 rounded-full", className)} />;
}
