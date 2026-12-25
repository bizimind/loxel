import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  RotateCwIcon,
  XIcon,
} from "lucide-react";
import { type MouseEvent, type ReactNode, type TouchEvent, useState } from "react";

import { ColumnResizeHandle, startLeftEdgeResize } from "@/components/ui/column-resize-handle";
import { ContextMenu, ContextMenuCheckboxItem } from "@/components/ui/context-menu";
import { dayjs } from "@/lib/dayjs";
import { FileTypeIcon } from "@/lib/file-icons";
import { formatBytes, formatCpu } from "@/lib/format-usage";
import type { Avatar, MonitorTab, ResourceNode, Sort, SortColumn } from "@/lib/resource-tree";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/store/ui";

import { STOP_LABELS, type StopKind, stopKind } from "./resource-actions";
import { ResourceAvatar, ResourceIcon, serverIconFile } from "./ResourceIcon";

export interface ResourceRowData {
  node: ResourceNode;
  depth: number;
  /** Null for a row with nothing below it. */
  isOpen: boolean | null;
  /** The worktree and tab of a process, in the flat list. */
  place?: string;
  /** The avatar of that worktree. */
  avatar?: Avatar;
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

/** A terminal active within this time shows "now". */
const ACTIVE_NOW_MS = 60_000;
/** Further tags are shown as "+N". */
const MAX_TAGS = 2;
/** The CPU bars fill up at this use at least, so an idle computer shows short bars. */
const MIN_FULL_BAR_CPU = 100;
/** Numbers from here up are highlighted. */
const HIGH_CPU_PERCENT = 80;
const HIGH_MEMORY_BYTES = 1024 ** 3;

interface Column {
  id: string;
  label: string;
  title?: string;
  /** What a click on the header sorts by. */
  sort?: SortColumn;
  /** What the header's menu also sorts by: the use of the process alone. */
  ownSort?: SortColumn;
  align: "left" | "right";
  /** The width in px until the user changes it. */
  width: number;
  minWidth: number;
}

/** Takes the space the other columns leave. */
const NAME_COLUMN = { label: "Name", sort: "name", align: "left" } as const;
const MIN_NAME_WIDTH = 240;

const COLUMNS: readonly Column[] = [
  {
    id: "cpu",
    label: "CPU",
    title: "In percent of one core. Right-click to sort by own use.",
    sort: "cpu",
    ownSort: "ownCpu",
    align: "right",
    width: 128,
    minWidth: 60,
  },
  {
    id: "memory",
    label: "Memory",
    title: "Includes compressed and swapped memory. Right-click to sort by own use.",
    sort: "memory",
    ownSort: "ownMemory",
    align: "right",
    width: 152,
    minWidth: 72,
  },
  {
    id: "lastActive",
    label: "Last active",
    title: "When a terminal last took input or printed",
    sort: "lastActive",
    align: "right",
    width: 104,
    minWidth: 56,
  },
  { id: "links", label: "Linked to", align: "left", width: 224, minWidth: 72 },
  { id: "actions", label: "", align: "left", width: 72, minWidth: 64 },
];

/** How far each level is indented, in px. */
const INDENT = 18;

const NUMBER_CELL = "relative px-2 text-right tabular-nums whitespace-nowrap";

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
  const resized = useUIStore((s) => s.resourceMonitorColumns);
  const setWidth = useUIStore((s) => s.setResourceMonitorColumn);
  const widths = COLUMNS.map(({ id, width }) => resized[id] ?? width);
  const heaviest = {
    cpu: Math.max(MIN_FULL_BAR_CPU, ...rows.map(({ node }) => node.total.cpu ?? 0)),
    memory: Math.max(1, ...rows.map(({ node }) => node.total.memory)),
  };
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table
        className="w-full table-fixed border-collapse text-xs"
        style={{ minWidth: MIN_NAME_WIDTH + widths.reduce((sum, width) => sum + width, 0) }}
      >
        <colgroup>
          <col />
          {COLUMNS.map(({ id }, index) => (
            <col key={id} style={{ width: widths[index] }} />
          ))}
        </colgroup>
        <thead className="bg-popover text-muted-foreground sticky top-0 z-10 shadow-[0_1px_0_var(--border)]">
          <tr>
            <HeaderCell column={NAME_COLUMN} sort={sort} onSort={onSort} />
            {COLUMNS.map((column, index) => (
              <HeaderCell
                key={column.id}
                column={column}
                sort={sort}
                onSort={onSort}
                onResizeStart={(e) =>
                  startLeftEdgeResize(e, {
                    startWidth: widths[index] ?? column.width,
                    minWidth: column.minWidth,
                    onResize: (width) => setWidth(column.id, width),
                  })
                }
                onResizeReset={() => setWidth(column.id, null)}
              />
            ))}
          </tr>
        </thead>
        <tbody onPointerEnter={() => onHold(true)} onPointerLeave={() => onHold(false)}>
          {rows.map((row) => (
            <ResourceRow
              key={row.node.id}
              row={row}
              heaviest={heaviest}
              sortColumn={sort.column}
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

interface HeaderCellProps {
  column: Pick<Column, "label" | "title" | "sort" | "ownSort" | "align">;
  sort: Sort;
  onSort: (column: SortColumn) => void;
  onResizeStart?: (e: MouseEvent | TouchEvent) => void;
  onResizeReset?: () => void;
}

function HeaderCell({
  column: { label, title, sort: totalSort, ownSort, align },
  sort,
  onSort,
  onResizeStart,
  onResizeReset,
}: HeaderCellProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; dialog: HTMLElement | null } | null>(
    null,
  );
  const isOwn = ownSort !== undefined && sort.column === ownSort;
  const isSorted = isOwn || (totalSort !== undefined && sort.column === totalSort);
  const Arrow = sort.descending ? ArrowDownIcon : ArrowUpIcon;
  const direction = sort.descending ? "descending" : "ascending";
  const layout = cn(
    "flex min-w-0 flex-1 items-center gap-1 overflow-hidden py-2 pr-2 whitespace-nowrap",
    align === "right" && "justify-end",
  );
  const openMenu = (e: MouseEvent, position: { x: number; y: number }) => {
    e.preventDefault();
    setMenu({ ...position, dialog: e.currentTarget.closest("dialog") });
  };
  return (
    <th
      aria-sort={isSorted ? direction : undefined}
      className="group/header relative p-0 font-medium"
      onContextMenu={ownSort && ((e) => openMenu(e, { x: e.clientX, y: e.clientY }))}
    >
      <div className={cn("flex items-center", ownSort ? "pl-1" : "pl-2")}>
        {ownSort && (
          <button
            type="button"
            aria-label={`Sort ${label} by`}
            aria-haspopup="menu"
            onClick={(e) => {
              const { left, bottom } = e.currentTarget.getBoundingClientRect();
              openMenu(e, { x: left, y: bottom });
            }}
            className={cn(
              "hover:text-foreground hover:bg-foreground/10 shrink-0 rounded p-0.5 opacity-0",
              "group-hover/header:opacity-100 focus-visible:opacity-100",
              menu && "opacity-100",
            )}
          >
            <ChevronDownIcon className="size-3" />
          </button>
        )}
        {totalSort ? (
          <button
            type="button"
            title={title}
            onClick={() => onSort(totalSort)}
            className={cn(
              layout,
              "hover:text-foreground",
              totalSort === "name" && "pl-3",
              isSorted && "text-foreground",
            )}
          >
            <span className="truncate">
              {label}
              {isOwn && " (own)"}
            </span>
            {isSorted && <Arrow className="size-3 shrink-0" aria-hidden />}
          </button>
        ) : (
          <div className={layout}>{label}</div>
        )}
      </div>
      {totalSort && ownSort && menu && (
        <ContextMenu
          open
          onOpenChange={(open) => !open && setMenu(null)}
          position={menu}
          container={menu.dialog}
        >
          {[
            { column: totalSort, text: "Sort by total" },
            { column: ownSort, text: "Sort by own" },
          ].map(({ column, text }) => (
            <ContextMenuCheckboxItem
              key={column}
              checked={sort.column === column}
              closeOnClick
              // The active one stays as it is. A click on the header reverses it.
              onCheckedChange={() => sort.column !== column && onSort(column)}
            >
              {text}
            </ContextMenuCheckboxItem>
          ))}
        </ContextMenu>
      )}
      {onResizeStart && (
        <ColumnResizeHandle
          edge="left"
          onStart={onResizeStart}
          onReset={onResizeReset}
          // A wider area than the line itself is easier to hit.
          className="bg-border before:absolute before:-inset-x-1.5 before:inset-y-0 before:content-['']"
        />
      )}
    </th>
  );
}

type ResourceRowProps = {
  row: ResourceRowData;
  sortColumn: SortColumn;
  /** The highest numbers in the table, which the bars are relative to. */
  heaviest: { cpu: number; memory: number };
} & Pick<ResourceTableProps, "highlighted" | "onToggle" | "onShowTab" | "onStop" | "onHighlight">;

function ResourceRow({
  row: { node, depth, isOpen, place, avatar },
  heaviest,
  sortColumn,
  highlighted,
  onToggle,
  onShowTab,
  onStop,
  onHighlight,
}: ResourceRowProps) {
  const stop = stopKind(node);
  const key = rowKey(node);
  const total = node.kind === "tab" ? undefined : node.total;
  const isTop = depth === 0 && node.own === null;
  const isContainer = node.own === null && node.kind !== "tab";
  return (
    <tr
      className={cn(
        "group h-8",
        isTop ? "bg-foreground/7" : "even:bg-foreground/3",
        isTop && "border-border border-y",
        isOpen !== null && "cursor-pointer",
        "hover:bg-link/15",
        key !== null && key === highlighted && "bg-link/20 even:bg-link/20",
      )}
      onClick={(e) => {
        const isControl = e.target instanceof Element && e.target.closest("button") !== null;
        if (isOpen !== null && !isControl) onToggle(node.id);
      }}
      onPointerEnter={() => onHighlight(key)}
      onPointerLeave={() => onHighlight(null)}
    >
      <td className="relative pr-2" style={{ paddingLeft: 12 + depth * INDENT }}>
        {Array.from({ length: depth }, (_, level) => (
          <span
            key={level}
            aria-hidden
            className="border-foreground/12 absolute inset-y-0 border-l"
            style={{ left: 20 + level * INDENT }}
          />
        ))}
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
          <ResourceIcon node={node} />
          <span
            className={cn(
              "max-w-full shrink-0 truncate",
              isContainer && "font-medium",
              isTop && "text-sm",
            )}
          >
            {node.label}
            {node.count !== undefined && (
              <span className="text-muted-foreground"> ×{node.count}</span>
            )}
          </span>
          {avatar && <ResourceAvatar avatar={avatar} />}
          {(place || node.detail) && (
            <span className="text-muted-foreground truncate" title={node.detail}>
              {place || node.detail}
            </span>
          )}
        </div>
      </td>
      <UsageCell
        total={total?.cpu}
        own={node.own?.cpu}
        full={heaviest.cpu}
        high={HIGH_CPU_PERCENT}
        format={formatCpu}
        isOwnFirst={sortColumn === "ownCpu"}
      />
      <UsageCell
        total={total?.memory}
        own={node.own?.memory}
        full={heaviest.memory}
        high={HIGH_MEMORY_BYTES}
        format={formatBytes}
        isOwnFirst={sortColumn === "ownMemory"}
      />
      <td className={cn(NUMBER_CELL, "text-muted-foreground")}>
        {node.lastActiveAt ? <LastActive at={node.lastActiveAt} /> : null}
      </td>
      <td className="px-2">
        <Links
          node={node}
          highlighted={highlighted}
          onShowTab={onShowTab}
          onHighlight={onHighlight}
        />
      </td>
      <td className="pr-3">
        <div className="flex justify-end gap-0.5 opacity-40 group-focus-within:opacity-100 group-hover:opacity-100">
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
              className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded p-1"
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
      className="text-muted-foreground hover:text-foreground hover:bg-foreground/10 rounded p-1"
    >
      {children}
    </button>
  );
}

interface UsageCellProps {
  /** The row and everything below it. Null while there is no measurement. */
  total: number | null | undefined;
  /** The row alone. */
  own: number | null | undefined;
  /** The value of a full bar. */
  full: number;
  /** Numbers from here up are highlighted. */
  high: number;
  format: (value: number) => string;
  /** The table is sorted by own use, so that number stands out. */
  isOwnFirst: boolean;
}

/**
 * The total, and the own use if it differs. The strong part of the bar is the own use, and the light
 * part is what runs below the row.
 */
function UsageCell({ total, own, full, high, format, isOwnFirst }: UsageCellProps) {
  if (total === null || total === undefined) {
    return (
      <td className={cn(NUMBER_CELL, "text-muted-foreground")}>{total === null ? "…" : "–"}</td>
    );
  }
  const isHigh = total >= high;
  const totalText = format(total);
  const ownText = typeof own === "number" ? format(own) : totalText;
  const hasOwn = ownText !== totalText;
  const ownShare = total > 0 ? Math.min(1, (own ?? 0) / total) : 0;
  return (
    <td className={NUMBER_CELL} title={hasOwn ? `Total ${totalText}, own ${ownText}` : undefined}>
      {total > 0 && (
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-1 right-1 flex justify-end overflow-hidden rounded-sm",
            isHigh ? "bg-warning/15" : "bg-link/15",
          )}
          style={{ width: `calc(${Math.min(1, total / full)} * (100% - 0.5rem))` }}
        >
          <span
            className={isHigh ? "bg-warning/35" : "bg-link/40"}
            style={{ width: `${ownShare * 100}%` }}
          />
        </span>
      )}
      <span className="relative flex items-baseline justify-end gap-2">
        {hasOwn && (
          <span
            className={cn(
              "truncate",
              isOwnFirst ? "text-foreground font-medium" : "text-muted-foreground text-[11px]",
              own && own >= high && "text-warning",
            )}
          >
            own {ownText}
          </span>
        )}
        <span
          className={cn(
            "shrink-0",
            isHigh && "text-warning font-medium",
            hasOwn && isOwnFirst && "text-muted-foreground font-normal",
          )}
        >
          {totalText}
        </span>
      </span>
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
      iconFile: tab.title,
      show: () => onShowTab(tab),
    })),
    ...(node.uses ?? []).map(({ id, label, name }) => ({
      key: id,
      label,
      iconFile: serverIconFile(name),
      show: undefined,
    })),
  ];
  const hidden = tags.slice(MAX_TAGS);
  return (
    <div className="flex min-w-0 items-center gap-1">
      {tags.slice(0, MAX_TAGS).map(({ key, label, iconFile, show }) => (
        <button
          key={key}
          type="button"
          disabled={!show}
          title={show ? `Go to ${label}` : label}
          onClick={show}
          onPointerEnter={() => onHighlight(key)}
          onPointerLeave={() => onHighlight(null)}
          className={cn(
            "border-foreground/15 bg-foreground/5 text-muted-foreground flex min-w-0 items-center gap-1 rounded border px-1.5 py-px",
            show && "hover:text-foreground",
            key === highlighted && "border-link text-foreground",
          )}
        >
          <FileTypeIcon filename={iconFile} className="size-3.5 shrink-0" />
          <span className="truncate">{label}</span>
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
