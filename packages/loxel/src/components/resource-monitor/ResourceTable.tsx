import {
  ActivityIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BoxIcon,
  BracesIcon,
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  FolderTreeIcon,
  LayersIcon,
  type LucideIcon,
  RotateCwIcon,
  TerminalSquareIcon,
  UnlinkIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { dayjs } from "@/lib/dayjs";
import { formatBytes, formatCpu } from "@/lib/format-usage";
import type {
  MonitorTab,
  ResourceNode,
  ResourceNodeKind,
  Sort,
  SortColumn,
  Usage,
} from "@/lib/resource-tree";
import { cn } from "@/lib/utils";

import { STOP_LABELS, type StopKind, stopKind } from "./resource-actions";

export interface ResourceRowData {
  node: ResourceNode;
  depth: number;
  /** Null for a row with nothing below it. */
  isOpen: boolean | null;
  /** The worktree and tab of a process, in the flat list. */
  place?: string;
}

interface ResourceTableProps {
  rows: readonly ResourceRowData[];
  sort: Sort;
  /** The tab or language server under the pointer. Its rows and tags are highlighted. */
  highlighted: string | null;
  onSort: (column: SortColumn) => void;
  onToggle: (id: string) => void;
  onShowTab: (tab: MonitorTab) => void;
  onStop: (node: ResourceNode, kind: StopKind) => void;
  onHighlight: (key: string | null) => void;
  /** Called with true when the pointer enters the rows, and false when it leaves. */
  onHold: (held: boolean) => void;
}

const ICONS: Record<ResourceNodeKind, LucideIcon> = {
  project: FolderIcon,
  worktree: FolderTreeIcon,
  terminal: TerminalSquareIcon,
  languageServer: BracesIcon,
  tab: FileIcon,
  process: ActivityIcon,
  group: LayersIcon,
  loxel: BoxIcon,
  detached: UnlinkIcon,
};

/** A terminal active within this time shows "now". */
const ACTIVE_NOW_MS = 60_000;
/** Further tags are shown as "+N". */
const MAX_TAGS = 2;
/** Numbers from here up are highlighted. */
const HIGH_CPU_PERCENT = 80;
const HIGH_MEMORY_BYTES = 1024 ** 3;

const NUMBER_CELL = "px-2 py-1 text-right tabular-nums whitespace-nowrap";

const tabKey = ({ windowId, worktreePath, id }: MonitorTab) =>
  JSON.stringify([windowId, worktreePath, id]);

/** The key that a row and its tags share, for highlighting. */
function rowKey({ kind, id, tab }: ResourceNode): string | null {
  if (kind === "languageServer") return id;
  return (kind === "tab" || kind === "terminal") && tab ? tabKey(tab) : null;
}

export function ResourceTable({
  rows,
  sort,
  highlighted,
  onSort,
  onToggle,
  onShowTab,
  onStop,
  onHighlight,
  onHold,
}: ResourceTableProps) {
  const header = (column: SortColumn, label: string, title?: string) => (
    <SortHeader column={column} label={label} title={title} sort={sort} onSort={onSort} />
  );
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full table-fixed border-collapse text-xs">
        <colgroup>
          <col />
          <col className="w-18" />
          <col className="w-20" />
          <col className="w-20" />
          <col className="w-24" />
          <col className="w-26" />
          <col className="w-56" />
          <col className="w-16" />
        </colgroup>
        <thead className="bg-popover text-muted-foreground sticky top-0 z-10 shadow-[0_1px_0_var(--border)]">
          <tr>
            {header("name", "Name")}
            {header("cpu", "CPU", "With everything below it, in percent of one core")}
            {header("ownCpu", "Own CPU", "Without what is below it")}
            {header(
              "memory",
              "Memory",
              "With everything below it, compressed and swapped included",
            )}
            {header("ownMemory", "Own Mem", "Without what is below it")}
            {header("lastActive", "Last active", "When a terminal last took input or printed")}
            <th className="px-2 py-2 text-left font-medium">Linked to</th>
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody onPointerEnter={() => onHold(true)} onPointerLeave={() => onHold(false)}>
          {rows.map((row) => (
            <ResourceRow
              key={row.node.id}
              row={row}
              highlighted={highlighted}
              onToggle={onToggle}
              onShowTab={onShowTab}
              onStop={onStop}
              onHighlight={onHighlight}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface SortHeaderProps {
  column: SortColumn;
  label: string;
  title: string | undefined;
  sort: Sort;
  onSort: (column: SortColumn) => void;
}

function SortHeader({ column, label, title, sort, onSort }: SortHeaderProps) {
  const isSorted = sort.column === column;
  const Arrow = sort.descending ? ArrowDownIcon : ArrowUpIcon;
  const direction = sort.descending ? "descending" : "ascending";
  return (
    <th aria-sort={isSorted ? direction : undefined} className="p-0 font-medium">
      <button
        type="button"
        title={title}
        onClick={() => onSort(column)}
        className={cn(
          "hover:text-foreground flex w-full items-center gap-1 px-2 py-2 whitespace-nowrap",
          column === "name" ? "pl-5" : "justify-end",
          isSorted && "text-foreground",
        )}
      >
        {label}
        {isSorted && <Arrow className="size-3 shrink-0" aria-hidden />}
      </button>
    </th>
  );
}

type ResourceRowProps = { row: ResourceRowData } & Pick<
  ResourceTableProps,
  "highlighted" | "onToggle" | "onShowTab" | "onStop" | "onHighlight"
>;

function ResourceRow({
  row: { node, depth, isOpen, place },
  highlighted,
  onToggle,
  onShowTab,
  onStop,
  onHighlight,
}: ResourceRowProps) {
  const Icon = ICONS[node.kind];
  const stop = stopKind(node);
  const key = rowKey(node);
  const total = node.kind === "tab" ? null : node.total;
  const isContainer = node.own === null && node.kind !== "tab";
  return (
    <tr
      className={cn(
        "group hover:bg-muted/60",
        key !== null && key === highlighted && "bg-accent text-accent-foreground",
      )}
      onPointerEnter={() => onHighlight(key)}
      onPointerLeave={() => onHighlight(null)}
    >
      <td className="py-1 pr-2" style={{ paddingLeft: 12 + depth * 16 }}>
        <div className="flex min-w-0 items-center gap-1.5">
          {isOpen === null ? (
            <span className="w-4 shrink-0" />
          ) : (
            <button
              type="button"
              aria-label={isOpen ? `Collapse ${node.label}` : `Expand ${node.label}`}
              aria-expanded={isOpen}
              onClick={() => onToggle(node.id)}
              className="text-muted-foreground hover:text-foreground flex size-4 shrink-0 items-center justify-center"
            >
              <ChevronRightIcon
                className={cn("size-3.5 transition-transform", isOpen && "rotate-90")}
              />
            </button>
          )}
          <Icon className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
          <span className={cn("max-w-full shrink-0 truncate", isContainer && "font-medium")}>
            {node.label}
            {node.count !== undefined && (
              <span className="text-muted-foreground"> ×{node.count}</span>
            )}
          </span>
          {(place || node.detail) && (
            <span className="text-muted-foreground truncate" title={node.detail}>
              {place || node.detail}
            </span>
          )}
        </div>
      </td>
      <CpuCell usage={total} />
      <CpuCell usage={node.own} isOwn />
      <MemoryCell usage={total} />
      <MemoryCell usage={node.own} isOwn />
      <td className={cn(NUMBER_CELL, "text-muted-foreground")}>
        {node.lastActiveAt ? <LastActive at={node.lastActiveAt} /> : null}
      </td>
      <td className="px-2 py-1">
        <Links
          node={node}
          highlighted={highlighted}
          onShowTab={onShowTab}
          onHighlight={onHighlight}
        />
      </td>
      <td className="py-1 pr-3">
        <div className="flex justify-end gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          {node.tab && (
            <RowButton label={`Go to ${node.tab.title}`} onClick={onShowTab} value={node.tab}>
              <ArrowRightIcon className="size-3.5" />
            </RowButton>
          )}
          {stop && (
            <button
              type="button"
              title={STOP_LABELS[stop]}
              aria-label={`${STOP_LABELS[stop]}: ${node.label}`}
              onClick={() => onStop(node, stop)}
              className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded p-0.5"
            >
              {stop === "restart" ? (
                <RotateCwIcon className="size-3.5" />
              ) : (
                <XIcon className="size-3.5" />
              )}
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

function RowButton<T>({
  label,
  value,
  onClick,
  children,
}: {
  label: string;
  value: T;
  onClick: (value: T) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      onClick={() => onClick(value)}
      className="text-muted-foreground hover:text-foreground rounded p-0.5 hover:bg-[var(--surface-2)]"
    >
      {children}
    </button>
  );
}

interface UsageCellProps {
  usage: Usage | null;
  isOwn?: boolean;
}

function CpuCell({ usage, isOwn = false }: UsageCellProps) {
  const isHigh = (usage?.cpu ?? 0) >= HIGH_CPU_PERCENT;
  return (
    <NumberCell isOwn={isOwn} isHigh={isHigh}>
      {usage ? (usage.cpu === null ? "…" : formatCpu(usage.cpu)) : "–"}
    </NumberCell>
  );
}

function MemoryCell({ usage, isOwn = false }: UsageCellProps) {
  const isHigh = (usage?.memory ?? 0) >= HIGH_MEMORY_BYTES;
  return (
    <NumberCell isOwn={isOwn} isHigh={isHigh}>
      {usage ? formatBytes(usage.memory) : "–"}
    </NumberCell>
  );
}

function NumberCell({
  isOwn,
  isHigh,
  children,
}: {
  isOwn: boolean;
  isHigh: boolean;
  children: ReactNode;
}) {
  return (
    <td
      className={cn(
        NUMBER_CELL,
        isOwn && "text-muted-foreground",
        isHigh && "text-warning font-medium",
      )}
    >
      {children}
    </td>
  );
}

function LastActive({ at }: { at: number }) {
  const time = dayjs(at);
  const isNow = Date.now() - at < ACTIVE_NOW_MS;
  return <span title={time.format("YYYY-MM-DD HH:mm")}>{isNow ? "now" : time.fromNow()}</span>;
}

type LinksProps = { node: ResourceNode } & Pick<
  ResourceTableProps,
  "highlighted" | "onShowTab" | "onHighlight"
>;

/** Tags for the tabs a language server serves, or the servers a tab uses. */
function Links({ node, highlighted, onShowTab, onHighlight }: LinksProps) {
  const tags = [
    ...(node.usedBy ?? []).map((tab) => ({
      key: tabKey(tab),
      label: tab.title,
      show: () => onShowTab(tab),
    })),
    ...(node.uses ?? []).map(({ id, label }) => ({ key: id, label, show: undefined })),
  ];
  const hidden = tags.slice(MAX_TAGS);
  return (
    <div className="flex min-w-0 items-center gap-1">
      {tags.slice(0, MAX_TAGS).map(({ key, label, show }) => (
        <button
          key={key}
          type="button"
          disabled={!show}
          title={show ? `Go to ${label}` : label}
          onClick={show}
          onPointerEnter={() => onHighlight(key)}
          onPointerLeave={() => onHighlight(null)}
          className={cn(
            "border-border bg-muted text-muted-foreground min-w-0 truncate rounded border px-1.5",
            show && "hover:text-foreground",
            key === highlighted && "bg-accent text-accent-foreground",
          )}
        >
          {label}
        </button>
      ))}
      {hidden.length > 0 && (
        <span
          className="text-muted-foreground shrink-0"
          title={hidden.map(({ label }) => label).join("\n")}
        >
          +{hidden.length}
        </span>
      )}
    </div>
  );
}
