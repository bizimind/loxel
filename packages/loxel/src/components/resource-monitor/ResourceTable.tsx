import {
  ArrowDownAZIcon,
  ArrowDownIcon,
  ArrowDownWideNarrowIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockArrowDownIcon,
  GlobeIcon,
  Link2Icon,
  type LucideIcon,
  SnowflakeIcon,
} from "lucide-react";
import { type MouseEvent, type TouchEvent, useState } from "react";

import { ColumnResizeHandle, startLeftEdgeResize } from "@/components/ui/column-resize-handle";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { dayjs } from "@/lib/dayjs";
import { FileTypeIcon } from "@/lib/file-icons";
import { formatBytes, formatCpu, formatRate } from "@/lib/format-usage";
import {
  type Avatar,
  type ColumnId,
  type MonitorTab,
  type Resource,
  type ResourceNode,
  type Sort,
  type Usage,
  amountOf,
  isColumnShown,
} from "@/lib/resource-tree";
import { formatTime, isToday } from "@/lib/time-of-day";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/store/ui";

import { RESOURCE_ICONS, ResourceAvatar, ResourceIcon, serverIconFile } from "./ResourceIcon";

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
  /** The resources that have a column. */
  resources: readonly Resource[];
  /** The table is about a stretch of time, so its numbers are averages and peaks. */
  isHistory: boolean;
  /** The resources whose columns the user can show. */
  offered: readonly Resource[];
  sort: Sort;
  /** The tab or language server under the pointer. Its rows and tags are highlighted. */
  highlighted: string | null;
  onSort: (key: SortKey) => void;
  onToggle: (id: string) => void;
  onShowTab: (tab: MonitorTab) => void;
  /** The row whose menu is open. */
  menuRow: string | null;
  onMenu: (e: MouseEvent, node: ResourceNode) => void;
  onHighlight: (key: string | null) => void;
  /** Called with true when the pointer enters the rows, and false when it leaves. */
  onHold: (held: boolean) => void;
}

/** A terminal active within this time counts as in use. */
const ACTIVE_NOW_MS = 60_000;
/** Further tags are shown as "+N". */
const MAX_TAGS = 2;
const MB = 1024 ** 2;

/** What a column is sorted by. */
export type SortKey = Omit<Sort, "descending">;

export const isSameSort = (a: SortKey, b: SortKey) =>
  a.column === b.column && Boolean(a.own) === Boolean(b.own) && Boolean(a.peak) === Boolean(b.peak);

interface ColumnSort extends SortKey {
  text: string;
  icon: LucideIcon;
  /** Shown in the header while this order is used. */
  suffix?: string;
}

interface Column {
  id: ColumnId;
  label: string;
  icon: LucideIcon;
  title?: string;
  /** What the header sorts by. A click uses the first, and a menu offers them all. */
  sorts?: readonly ColumnSort[];
  align: "left" | "right";
  /** The width in px until the user changes it. */
  width: number;
  minWidth: number;
}

/** The column of a resource. Its cells show the total and the own use. */
interface ResourceColumn extends Column {
  id: Resource;
  format: (value: number) => string;
  /** Numbers from here up are highlighted. */
  high: number;
  /** The bars fill up at this use at least, so an idle computer shows short bars. */
  minFull: number;
  /** A line for the tooltip of a cell. */
  describe?: (total: Usage) => string | null;
}

const NO_SORTS: readonly ColumnSort[] = [];

/** Takes the space the other columns leave. */
const NAME_COLUMN = {
  label: "Name",
  title: "Right-click to sort by when terminals were last active.",
  sorts: [
    { column: "name", text: "Sort by name", icon: ArrowDownAZIcon },
    {
      column: "lastActive",
      text: "Sort by last active",
      icon: ClockArrowDownIcon,
      suffix: "last active",
    },
  ],
  align: "left",
} satisfies Pick<Column, "label" | "title" | "sorts" | "align">;
/** The history does not keep when terminals were active. */
const HISTORY_NAME_COLUMN = {
  ...NAME_COLUMN,
  title: undefined,
  sorts: NAME_COLUMN.sorts.filter(({ column }) => column === "name"),
};
const MIN_NAME_WIDTH = 240;

const resourceSorts = (id: Resource): readonly ColumnSort[] => [
  { column: id, text: "Sort by total", icon: ArrowDownWideNarrowIcon },
  { column: id, own: true, text: "Sort by own", icon: ArrowDownWideNarrowIcon, suffix: "own" },
];
const HISTORY_SORTS = {
  cpu: historySorts("cpu"),
  memory: historySorts("memory"),
  disk: historySorts("disk"),
} satisfies Record<Resource, readonly ColumnSort[]>;
function historySorts(id: Resource): readonly ColumnSort[] {
  return [
    { column: id, text: "Sort by average", icon: ArrowDownWideNarrowIcon },
    { column: id, peak: true, text: "Sort by peak", icon: ArrowDownWideNarrowIcon, suffix: "peak" },
  ];
}
const HISTORY_HINT = "The average, and the most it used at once. Right-click to sort by that.";
const OWN_HINT = "The small number is the process alone. Right-click to sort by it.";

const RESOURCE_COLUMNS: Record<Resource, ResourceColumn> = {
  cpu: {
    id: "cpu",
    label: "CPU",
    icon: RESOURCE_ICONS.cpu,
    title: `In percent of one core. ${OWN_HINT}`,
    sorts: resourceSorts("cpu"),
    align: "right",
    width: 132,
    minWidth: 60,
    format: formatCpu,
    high: 80,
    minFull: 100,
    describe: ({ finishedCpu }) => {
      const text = formatCpu(finishedCpu);
      return text === formatCpu(0) ? null : `${text} from commands that have ended`;
    },
  },
  memory: {
    id: "memory",
    label: "Memory",
    icon: RESOURCE_ICONS.memory,
    title: `Includes compressed and swapped memory. ${OWN_HINT}`,
    sorts: resourceSorts("memory"),
    align: "right",
    width: 162,
    minWidth: 72,
    format: formatBytes,
    high: 1024 * MB,
    minFull: 1,
  },
  disk: {
    id: "disk",
    label: "Disk",
    icon: RESOURCE_ICONS.disk,
    title: `Data read and written per second. ${OWN_HINT}`,
    sorts: resourceSorts("disk"),
    align: "right",
    width: 128,
    minWidth: 72,
    format: formatRate,
    high: 100 * MB,
    minFull: 10 * MB,
    describe: ({ disk }) =>
      disk && `Read ${formatRate(disk.read)}, written ${formatRate(disk.written)}`,
  },
};

const LINKS_COLUMN: Column = {
  id: "links",
  label: "Linked to",
  icon: Link2Icon,
  align: "left",
  width: 172,
  minWidth: 72,
};

/** How far each level is indented, in px. */
const INDENT = 18;

const NUMBER_CELL = "relative px-2 text-right tabular-nums whitespace-nowrap";

const tabKey = ({ windowId, worktreePath, id }: MonitorTab) =>
  JSON.stringify([windowId, worktreePath, id]);

/** The key that a row and its tags share, for highlighting. */
function rowKey({ kind, id, tab }: ResourceNode): string | null {
  if (kind === "languageServer" || kind === "sharedPageProcess") return id;
  const isTab = kind === "tab" || kind === "browserPage" || kind === "terminal";
  return isTab && tab ? tabKey(tab) : null;
}

export function ResourceTable({
  rows,
  resources,
  isHistory,
  offered,
  sort,
  highlighted,
  onSort,
  onToggle,
  onShowTab,
  menuRow,
  onMenu,
  onHighlight,
  onHold,
}: ResourceTableProps) {
  const resized = useUIStore((s) => s.resourceMonitorColumns);
  const setWidth = useUIStore((s) => s.setResourceMonitorColumn);
  // Only what tabs share, such as a language server, and those tabs have links.
  const hasLinks = rows.some(({ node }) => node.usedBy?.length || node.uses?.length);
  const showsLinks = useUIStore((s) => isColumnShown(s.resourceMonitorShown, "links")) && hasLinks;
  const resourceColumns = resources.map((id): ResourceColumn =>
    isHistory
      ? { ...RESOURCE_COLUMNS[id], sorts: HISTORY_SORTS[id], title: HISTORY_HINT }
      : RESOURCE_COLUMNS[id],
  );
  const columns: Column[] = showsLinks ? [...resourceColumns, LINKS_COLUMN] : resourceColumns;
  const widths = columns.map(({ id, width }) => resized[id] ?? width);
  const bars = resourceColumns.map((column) => ({
    column,
    full: Math.max(
      column.minFull,
      ...rows.map(({ node }) => amountOf(node.peak ?? node.total, column.id) ?? 0),
    ),
  }));
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table
        className="w-full table-fixed border-collapse text-xs"
        style={{ minWidth: MIN_NAME_WIDTH + widths.reduce((sum, width) => sum + width, 0) }}
      >
        <colgroup>
          <col />
          {columns.map(({ id }, index) => (
            <col key={id} style={{ width: widths[index] }} />
          ))}
        </colgroup>
        <thead className="bg-popover text-muted-foreground sticky top-0 z-10 shadow-[0_1px_0_var(--border)]">
          <tr>
            <HeaderCell
              column={isHistory ? HISTORY_NAME_COLUMN : NAME_COLUMN}
              offered={offered}
              hasLinks={hasLinks}
              sort={sort}
              onSort={onSort}
            />
            {columns.map((column, index) => (
              <HeaderCell
                key={column.id}
                column={column}
                offered={offered}
                hasLinks={hasLinks}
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
              bars={bars}
              sort={sort}
              highlighted={highlighted}
              onToggle={onToggle}
              onShowTab={onShowTab}
              showsLinks={showsLinks}
              isMenuOpen={row.node.id === menuRow}
              onMenu={onMenu}
              onHighlight={onHighlight}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface HeaderCellProps {
  column: Pick<Column, "label" | "title" | "sorts" | "align"> & Partial<Pick<Column, "icon">>;
  offered: readonly Resource[];
  /** Whether any row has links, so that their column can be shown. */
  hasLinks: boolean;
  sort: Sort;
  onSort: ResourceTableProps["onSort"];
  onResizeStart?: (e: MouseEvent | TouchEvent) => void;
  onResizeReset?: () => void;
}

function HeaderCell({
  column: { label, icon: Icon, title, sorts = NO_SORTS, align },
  offered,
  hasLinks,
  sort,
  onSort,
  onResizeStart,
  onResizeReset,
}: HeaderCellProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; dialog: HTMLElement | null } | null>(
    null,
  );
  const [firstSort] = sorts;
  const isActive = (option: ColumnSort) => isSameSort(option, sort);
  const active = sorts.find(isActive);
  const Arrow = sort.descending ? ArrowDownIcon : ArrowUpIcon;
  const direction = sort.descending ? "descending" : "ascending";
  const layout = cn(
    "flex min-w-0 items-center gap-1 overflow-hidden py-2 pr-2 whitespace-nowrap",
    align === "right" && "flex-1 justify-end",
  );
  const openMenu = (e: MouseEvent, position: { x: number; y: number }) => {
    e.preventDefault();
    setMenu({ ...position, dialog: e.currentTarget.closest("dialog") });
  };
  const menuButton = (
    <button
      type="button"
      aria-label={`${label} column options`}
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
  );
  return (
    <th
      aria-sort={active ? direction : undefined}
      className="group/header relative p-0 font-medium"
      onContextMenu={(e) => openMenu(e, { x: e.clientX, y: e.clientY })}
    >
      <div className={cn("flex items-center", align === "left" ? "pl-3" : "pl-1")}>
        {align === "right" && menuButton}
        {firstSort ? (
          <button
            type="button"
            title={title}
            onClick={() => onSort(firstSort)}
            className={cn(layout, "hover:text-foreground", active && "text-foreground")}
          >
            {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
            <span className="truncate">
              {label}
              {active?.suffix && ` (${active.suffix})`}
            </span>
            {active && <Arrow className="size-3 shrink-0" aria-hidden />}
          </button>
        ) : (
          <div className={layout}>
            {Icon && <Icon className="size-3.5 shrink-0" aria-hidden />}
            <span className="truncate">{label}</span>
          </div>
        )}
        {align === "left" && menuButton}
      </div>
      {menu && (
        <ContextMenu
          open
          onOpenChange={(open) => !open && setMenu(null)}
          position={menu}
          container={menu.dialog}
        >
          {sorts.map((option) => (
            <ContextMenuCheckboxItem
              key={option.text}
              checked={isActive(option)}
              closeOnClick
              // The active one stays as it is. A click on the header reverses it.
              onCheckedChange={() => {
                if (!isActive(option)) onSort(option);
              }}
            >
              <option.icon className="size-3.5" aria-hidden />
              {option.text}
            </ContextMenuCheckboxItem>
          ))}
          {firstSort && <ContextMenuSeparator />}
          <ColumnItems offered={offered} hasLinks={hasLinks} />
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

/** A check mark for each column the table can show. The menu stays open to change several. */
function ColumnItems({ offered, hasLinks }: Pick<HeaderCellProps, "offered" | "hasLinks">) {
  const chosen = useUIStore((s) => s.resourceMonitorShown);
  const setShown = useUIStore((s) => s.setResourceMonitorShown);
  const columns = [
    ...offered.map((id) => RESOURCE_COLUMNS[id]),
    ...(hasLinks ? [LINKS_COLUMN] : []),
  ];
  return columns.map(({ id, label, icon: Icon }) => (
    <ContextMenuCheckboxItem
      key={id}
      checked={isColumnShown(chosen, id)}
      onCheckedChange={(shown) => setShown(id, shown)}
    >
      <Icon className="size-3.5" aria-hidden />
      {label}
    </ContextMenuCheckboxItem>
  ));
}

type ResourceRowProps = {
  row: ResourceRowData;
  sort: Sort;
  /** The columns with bars. `full` is the value of a full bar. */
  bars: readonly { column: ResourceColumn; full: number }[];
  /** Whether the table has the column for links. */
  showsLinks: boolean;
  isMenuOpen: boolean;
} & Pick<ResourceTableProps, "highlighted" | "onToggle" | "onShowTab" | "onMenu" | "onHighlight">;

function ResourceRow({
  row: { node, depth, isOpen, place, avatar },
  bars,
  sort,
  highlighted,
  onToggle,
  onShowTab,
  showsLinks,
  isMenuOpen,
  onMenu,
  onHighlight,
}: ResourceRowProps) {
  const key = rowKey(node);
  const isTop = depth === 0 && node.own === null;
  const isContainer = node.own === null && !["tab", "browserPage", "terminal"].includes(node.kind);
  return (
    <tr
      className={cn(
        "group h-8",
        isTop ? "bg-foreground/7" : "even:bg-foreground/3",
        isTop && "border-border border-y",
        isOpen !== null && "cursor-pointer",
        "hover:bg-link/15",
        ((key !== null && key === highlighted) || isMenuOpen) && "bg-link/20 even:bg-link/20",
      )}
      onContextMenu={(e) => onMenu(e, node)}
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
            <span className="text-muted-foreground truncate" title={node.hint ?? node.detail}>
              {place || node.detail}
            </span>
          )}
          {typeof node.endedAt === "number" && (
            <span className="border-border text-muted-foreground shrink-0 rounded border px-1 text-[10px] tabular-nums">
              Ended {isToday(node.endedAt) ? "" : "yesterday "}
              {formatTime(node.endedAt)}
            </span>
          )}
          {node.isFrozen ? (
            <span className="text-link flex shrink-0 items-center gap-1">
              <SnowflakeIcon className="size-3" aria-hidden />
              Frozen
            </span>
          ) : (
            node.lastActiveAt && <LastActive at={node.lastActiveAt} />
          )}
        </div>
      </td>
      {bars.map(({ column, full }) =>
        node.peak === undefined ? (
          <UsageCell
            key={column.id}
            node={node}
            column={column}
            full={full}
            isOwnFirst={sort.column === column.id && Boolean(sort.own)}
          />
        ) : (
          <HistoryCell
            key={column.id}
            average={amountOf(node.total, column.id) ?? 0}
            peak={node.peak && amountOf(node.peak, column.id)}
            column={column}
            full={full}
            isPeakFirst={sort.column === column.id && Boolean(sort.peak)}
          />
        ),
      )}
      {showsLinks && (
        <td className="px-2">
          <Links
            node={node}
            highlighted={highlighted}
            onShowTab={onShowTab}
            onHighlight={onHighlight}
          />
        </td>
      )}
    </tr>
  );
}

interface HistoryCellProps {
  average: number;
  /** Null if it is not known. */
  peak: number | null;
  column: ResourceColumn;
  full: number;
  /** The table is sorted by peak, so that number stands out. */
  isPeakFirst: boolean;
}

/** The strong part of the bar is the average, and the light part goes up to the peak. */
function HistoryCell({ average, peak, column, full, isPeakFirst }: HistoryCellProps) {
  const { format, high } = column;
  if (average === 0 && !peak) {
    // Such as the memory of commands that ended before it could be measured.
    return <td className={cn(NUMBER_CELL, "text-muted-foreground")}>–</td>;
  }
  const averageText = format(average);
  const peakText = peak === null ? null : format(peak);
  const hasPeak = peakText !== null && peakText !== averageText;
  const isHigh = average >= high;
  const width = (value: number) => `calc(${Math.min(1, value / full)} * (100% - 0.5rem))`;
  const bar = "absolute inset-y-1 right-1 rounded-sm";
  return (
    <td
      className={NUMBER_CELL}
      title={hasPeak ? `Average ${averageText}, peak ${peakText}` : undefined}
    >
      <span
        aria-hidden
        className={cn(bar, isHigh ? "bg-warning/15" : "bg-link/15")}
        style={{ width: width(peak ?? 0) }}
      />
      <span
        aria-hidden
        className={cn(bar, isHigh ? "bg-warning/35" : "bg-link/40")}
        style={{ width: width(average) }}
      />
      <span className="relative flex items-baseline justify-end gap-2">
        {hasPeak && (
          <span
            className={cn(
              "truncate",
              isPeakFirst ? "text-foreground font-medium" : "text-muted-foreground text-[11px]",
            )}
          >
            peak {peakText}
          </span>
        )}
        <span
          className={cn(
            "shrink-0",
            isHigh && "text-warning font-medium",
            hasPeak && isPeakFirst && "text-muted-foreground font-normal",
          )}
        >
          {averageText}
        </span>
      </span>
    </td>
  );
}

interface UsageCellProps {
  node: ResourceNode;
  column: ResourceColumn;
  /** The value of a full bar. */
  full: number;
  /** The table is sorted by own use, so that number stands out. */
  isOwnFirst: boolean;
}

/**
 * The total, and the own use if it differs. The strong part of the bar is the own use, and the light
 * part is what runs below the row.
 */
function UsageCell({ node, column, full, isOwnFirst }: UsageCellProps) {
  const { id, format, high, describe } = column;
  const total = amountOf(node.total, id);
  const own = node.own && amountOf(node.own, id);
  // A tab has no process, and a browser page can have none of its own.
  const hasProcess = node.kind !== "tab" && !(node.kind === "browserPage" && node.size === 0);
  if (!hasProcess || total === null) {
    // Every process has a CPU number from the second sample on. What is still missing then cannot
    // be read.
    const isWaiting = hasProcess && node.total.cpu === null;
    return <td className={cn(NUMBER_CELL, "text-muted-foreground")}>{isWaiting ? "…" : "–"}</td>;
  }
  const isHigh = total >= high;
  const totalText = format(total);
  const ownText = typeof own === "number" ? format(own) : totalText;
  const hasOwn = ownText !== totalText;
  const ownShare = total > 0 ? Math.min(1, (own ?? 0) / total) : 0;
  const title = [hasOwn && `Total ${totalText}, own ${ownText}`, describe?.(node.total)]
    .filter(Boolean)
    .join("\n");
  return (
    <td className={NUMBER_CELL} title={title || undefined}>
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
            {ownText}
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

/** When a terminal was last active. Terminals in use show nothing. */
function LastActive({ at }: { at: number }) {
  if (Date.now() - at < ACTIVE_NOW_MS) return null;
  const time = dayjs(at);
  return (
    <span
      className="text-muted-foreground shrink-0"
      title={`Last active ${time.format("YYYY-MM-DD HH:mm")}`}
    >
      · {time.fromNow()}
    </span>
  );
}

type LinksProps = { node: ResourceNode } & Pick<
  ResourceTableProps,
  "highlighted" | "onShowTab" | "onHighlight"
>;

/** Tags for the tabs that use the row, or the rows a tab uses. */
function Links({ node, highlighted, onShowTab, onHighlight }: LinksProps) {
  const tags = [
    ...(node.usedBy ?? []).map((tab) => ({
      key: tabKey(tab),
      label: tab.title,
      // Undefined for what browser pages use.
      iconFile: tab.group === "browserPages" ? undefined : tab.title,
      show: () => onShowTab(tab),
    })),
    ...(node.uses ?? []).map(({ id, label, languageServer }) => ({
      key: id,
      label,
      iconFile: languageServer && serverIconFile(languageServer),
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
          {iconFile ? (
            <FileTypeIcon filename={iconFile} className="size-3.5 shrink-0" />
          ) : (
            <GlobeIcon className="size-3.5 shrink-0" aria-hidden />
          )}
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
