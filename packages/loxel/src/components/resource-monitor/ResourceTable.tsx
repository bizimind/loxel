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
import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  type TouchEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { TREE_NAME_ATTR, TREE_PATH_ATTR } from "@/components/tree";
import { ColumnResizeHandle, startLeftEdgeResize } from "@/components/ui/column-resize-handle";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { getTreeActionForEvent, useTreeKeyboardNav } from "@/hooks/useTreeKeyboardNav";
import { dayjs } from "@/lib/dayjs";
import { FileTypeIcon } from "@/lib/file-icons";
import { formatBytes, formatCpu, formatRate } from "@/lib/format-usage";
import {
  type Avatar,
  type ColumnId,
  type MonitorTab,
  type Resource,
  type ResourceNode,
  type RevealTarget,
  type Sort,
  type Usage,
  amountOf,
  isColumnShown,
} from "@/lib/resource-tree";
import { formatTime, isToday } from "@/lib/time-of-day";
import { cn } from "@/lib/utils";
import { useUIStore } from "@/store/ui";

import {
  PageIcon,
  RESOURCE_ICONS,
  ResourceAvatar,
  ResourceIcon,
  serverIconFile,
} from "./ResourceIcon";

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
  onReveal: (target: RevealTarget) => void;
  /** The row whose menu is open. */
  menuRow: string | null;
  onMenu: (e: MouseEvent, node: ResourceNode) => void;
  onHighlight: (key: string | null) => void;
  /** Called with true when the pointer enters the rows, and false when it leaves. */
  onHold: (held: boolean) => void;
  /** The element with the rows, to focus one from outside. */
  bodyRef: RefObject<HTMLTableSectionElement | null>;
  /** Called for each key pressed on a row. */
  onRowKey: () => void;
  /** Called when the user moves up from the first row. */
  onLeaveTop: () => void;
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

/** What Loxel runs for itself stands back, until the user looks at it. */
const DIMMED = "opacity-55 group-hover:opacity-100 group-focus:opacity-100";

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
  onReveal,
  menuRow,
  onMenu,
  onHighlight,
  onHold,
  bodyRef,
  onRowKey,
  onLeaveTop,
}: ResourceTableProps) {
  const { cursor, onFocus, onBlur } = useRowCursor(rows, bodyRef);
  useRowGlide(bodyRef, rows);
  const handleTreeKey = useTreeKeyboardNav(bodyRef, onToggle);
  const handleKeyDown = (e: KeyboardEvent) => {
    if (!(e.target instanceof HTMLElement)) return;
    const row = e.target.closest<HTMLElement>(`[${TREE_PATH_ATTR}]`);
    if (!row) return;
    const action = getTreeActionForEvent(e);
    if (e.target !== row) {
      // Enter and Space press the focused button. The other keys work from its row.
      if (action === null || action === "tree.open" || action === "tree.toggleExpanded") return;
      row.focus();
    }
    onRowKey();
    if (action === "tree.focusPrevious" && row === bodyRef.current?.firstElementChild) {
      e.preventDefault();
      onLeaveTop();
      return;
    }
    if (handleTreeKey(e) || action !== "tree.open") return;
    e.preventDefault();
    const pressed = rows.find(({ node }) => node.id === row.getAttribute(TREE_PATH_ATTR));
    if (!pressed) return;
    const { node, isOpen } = pressed;
    // A row that opens is only revealed if it is a tab itself.
    if (node.target && (node.tab || isOpen === null)) onReveal(node.target);
    else if (isOpen !== null) onToggle(node.id);
  };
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
    // The scroll padding keeps a focused row clear of the sticky header.
    // Fading in as it first shows
    <div className="resource-table border-border animate-in fade-in-0 mx-5 mb-4 min-h-0 flex-1 cursor-default scroll-pt-9 overflow-auto rounded-md border duration-200 select-none">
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
        <tbody
          ref={bodyRef}
          onPointerEnter={() => onHold(true)}
          onPointerLeave={() => onHold(false)}
          onKeyDown={handleKeyDown}
          onFocus={onFocus}
          onBlur={onBlur}
        >
          {rows.map((row) => (
            <ResourceRow
              key={row.node.id}
              row={row}
              bars={bars}
              sort={sort}
              highlighted={highlighted}
              onToggle={onToggle}
              onReveal={onReveal}
              showsLinks={showsLinks}
              isMenuOpen={row.node.id === menuRow}
              isCursor={row.node.id === cursor}
              onMenu={onMenu}
              onHighlight={onHighlight}
            />
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** How long a row takes to glide to its new place when the order changes. */
const GLIDE_MS = 240;

/**
 * Rows glide to their new places when the order changes (a refresh resorting them, a row opening
 * above them), rather than jumping there: each row that moved starts where it was and slides to
 * where it is now. New rows appear in place.
 */
function useRowGlide(
  bodyRef: RefObject<HTMLTableSectionElement | null>,
  rows: readonly ResourceRowData[],
): void {
  const tops = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = new Map<string, number>();
    for (const row of body.querySelectorAll<HTMLElement>(`:scope > tr[${TREE_PATH_ATTR}]`)) {
      const id = row.getAttribute(TREE_PATH_ATTR) ?? "";
      // Where the row is laid out, whatever a glide still in flight moves it by
      const top = row.offsetTop;
      next.set(id, top);
      const before = tops.current.get(id);
      if (reduced || before === undefined || before === top) continue;
      row.animate([{ transform: `translateY(${before - top}px)` }, { transform: "none" }], {
        duration: GLIDE_MS,
        easing: "cubic-bezier(0.2, 0, 0, 1)",
      });
    }
    tops.current = next;
  }, [bodyRef, rows]);
}

/**
 * The row the keyboard is on. It is the only one Tab stops at. When a focused row goes away, such
 * as an ended process, the row in its place gets the focus.
 */
function useRowCursor(
  rows: readonly ResourceRowData[],
  bodyRef: RefObject<HTMLTableSectionElement | null>,
) {
  const [last, setLast] = useState<string | null>(null);
  const focused = useRef<{ id: string; index: number } | null>(null);

  useLayoutEffect(() => {
    if (!focused.current) return;
    const { id, index } = focused.current;
    const now = rows.findIndex(({ node }) => node.id === id);
    if (now !== -1) {
      focused.current.index = now;
      return;
    }
    const next = bodyRef.current?.children[Math.min(index, rows.length - 1)];
    if (next instanceof HTMLElement) next.focus({ preventScroll: true });
  }, [rows, bodyRef]);

  const onFocus = (e: FocusEvent) => {
    const id = e.target.closest(`[${TREE_PATH_ATTR}]`)?.getAttribute(TREE_PATH_ATTR);
    if (!id) return;
    focused.current = { id, index: rows.findIndex(({ node }) => node.id === id) };
    setLast(id);
  };
  const onBlur = () => {
    focused.current = null;
  };
  const cursor = rows.some(({ node }) => node.id === last) ? last : rows[0]?.node.id;
  return { cursor, onFocus, onBlur };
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
  /** Whether Tab stops at this row and its links. */
  isCursor: boolean;
} & Pick<ResourceTableProps, "highlighted" | "onToggle" | "onReveal" | "onMenu" | "onHighlight">;

function ResourceRow({
  row: { node, depth, isOpen, place, avatar },
  bars,
  sort,
  highlighted,
  onToggle,
  onReveal,
  showsLinks,
  isMenuOpen,
  isCursor,
  onMenu,
  onHighlight,
}: ResourceRowProps) {
  const key = rowKey(node);
  const isTop = depth === 0 && node.own === null;
  const isDimmed = Boolean(node.isInternal) && !isMenuOpen;
  const isContainer = node.own === null && !["tab", "browserPage", "terminal"].includes(node.kind);
  return (
    <tr
      {...{ [TREE_PATH_ATTR]: node.id, [TREE_NAME_ATTR]: node.label }}
      {...(isOpen === null ? undefined : { "data-tree-dir": "" })}
      {...(isOpen ? { "data-tree-expanded": "" } : undefined)}
      data-tree-depth={depth}
      tabIndex={isCursor ? 0 : -1}
      className={cn(
        "group h-8",
        // As in the files tree, light themes show the focused row by its outline only.
        "outline-ring/55 dark:outline-ring dark:focus:bg-primary/50 -outline-offset-1 focus:outline",
        isTop ? "bg-foreground/7" : "even:bg-foreground/3",
        isTop && "border-border border-y",
        isOpen !== null && "cursor-pointer",
        "hover:bg-link/15",
        key !== null && key === highlighted && "bg-link/20 even:bg-link/20",
        // The open menu has the focus, and its row still looks focused.
        isMenuOpen && "dark:bg-primary/50 dark:even:bg-primary/50 outline",
      )}
      onContextMenu={(e) => {
        // The menu gives the focus back to the row when it closes.
        e.currentTarget.focus({ preventScroll: true });
        onMenu(e, node);
      }}
      onClick={(e) => {
        const isControl = e.target instanceof Element && e.target.closest("button") !== null;
        if (isControl) return;
        // The arrow keys continue from the row that was clicked.
        e.currentTarget.focus({ preventScroll: true });
        if (isOpen !== null) onToggle(node.id);
      }}
      onPointerEnter={() => onHighlight(key)}
      onPointerLeave={() => onHighlight(null)}
    >
      <td
        className={cn("relative pr-2", isDimmed && DIMMED)}
        style={{ paddingLeft: 12 + depth * INDENT }}
      >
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
              tabIndex={-1}
              onClick={(e) => {
                e.currentTarget.closest("tr")?.focus({ preventScroll: true });
                onToggle(node.id);
              }}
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
          <State node={node} />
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
            isDimmed={isDimmed}
          />
        ) : (
          <HistoryCell
            key={column.id}
            average={amountOf(node.total, column.id) ?? 0}
            peak={node.peak && amountOf(node.peak, column.id)}
            column={column}
            full={full}
            isPeakFirst={sort.column === column.id && Boolean(sort.peak)}
            isDimmed={isDimmed}
          />
        ),
      )}
      {showsLinks && (
        <td className={cn("px-2", isDimmed && DIMMED)}>
          <Links
            node={node}
            isCursor={isCursor}
            highlighted={highlighted}
            onReveal={onReveal}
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
  isDimmed: boolean;
}

/** The strong part of the bar is the average, and the light part goes up to the peak. */
function HistoryCell({ average, peak, column, full, isPeakFirst, isDimmed }: HistoryCellProps) {
  const { format, high } = column;
  if (average === 0 && !peak) {
    // Such as the memory of commands that ended before it could be measured.
    return <td className={cn(NUMBER_CELL, "text-muted-foreground", isDimmed && DIMMED)}>–</td>;
  }
  const averageText = format(average);
  const peakText = peak === null ? null : format(peak);
  const hasPeak = peakText !== null && peakText !== averageText;
  const isHigh = average >= high;
  // The last column's cells pad in further from the table's edge, their bars too (`--cell-end`)
  const width = (value: number) =>
    `calc(${Math.min(1, value / full)} * (100% - 0.5rem - var(--cell-end, 0px)))`;
  const bar = "absolute inset-y-1 right-[calc(var(--cell-end,0px)+0.25rem)] rounded-sm";
  return (
    <td
      className={cn(NUMBER_CELL, isDimmed && !isHigh && DIMMED)}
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
  isDimmed: boolean;
}

/**
 * Whether the row has numbers. Runs of a tool that have ended still count, for the rows above it
 * too.
 */
const hasProcess = ({ kind, size, total }: ResourceNode) =>
  size > 0 || kind === "tool" || total.cpu !== null;

/** The numbers of a cell. `own` is null if it reads the same as the total. */
function usageTexts(node: ResourceNode, { id, format }: ResourceColumn) {
  const amount = amountOf(node.total, id);
  if (!hasProcess(node) || amount === null) return null;
  const total = format(amount);
  const ownAmount = node.own && amountOf(node.own, id);
  const own = ownAmount === null ? total : format(ownAmount);
  return { total, own: own === total ? null : own };
}

/**
 * The row's name and numbers as text, such as `claude: CPU 152% (own 2%), Memory 3 MB`. In the
 * history, the average and the peak. Null if it has no numbers.
 */
export function statsText(node: ResourceNode, resources: readonly Resource[]): string | null {
  const stats = resources.flatMap((id) => {
    const texts = usageTexts(node, RESOURCE_COLUMNS[id]);
    if (!texts) return [];
    if (node.peak !== undefined) {
      const { label, format } = RESOURCE_COLUMNS[id];
      const peak = node.peak && amountOf(node.peak, id);
      const most = peak === null ? "" : ` (peak ${format(peak)})`;
      return [`${label} ${texts.total} on average${most}`];
    }
    const own = texts.own === null ? "" : ` (own ${texts.own})`;
    return [`${RESOURCE_COLUMNS[id].label} ${texts.total}${own}`];
  });
  return stats.length > 0 ? `${node.label}: ${stats.join(", ")}` : null;
}

/**
 * The total, and the own use if it differs. The strong part of the bar is the own use, and the light
 * part is what runs below the row.
 */
function UsageCell({ node, column, full, isOwnFirst, isDimmed }: UsageCellProps) {
  const { id, high, describe } = column;
  const total = amountOf(node.total, id);
  const own = node.own && amountOf(node.own, id);
  const texts = usageTexts(node, column);
  if (!texts || total === null) {
    // Every process has a CPU number from the second sample on. What is still missing then cannot
    // be read.
    const isWaiting = hasProcess(node) && node.total.cpu === null;
    return (
      <td className={cn(NUMBER_CELL, "text-muted-foreground", isDimmed && DIMMED)}>
        {isWaiting ? "…" : "–"}
      </td>
    );
  }
  const isHigh = total >= high;
  const { total: totalText, own: ownText } = texts;
  const hasOwn = ownText !== null;
  const ownShare = total > 0 ? Math.min(1, (own ?? 0) / total) : 0;
  const title = [hasOwn && `Total ${totalText}, own ${ownText}`, describe?.(node.total)]
    .filter(Boolean)
    .join("\n");
  return (
    // A high number is never dimmed, so that it is noticed.
    <td className={cn(NUMBER_CELL, isDimmed && !isHigh && DIMMED)} title={title || undefined}>
      {total > 0 && (
        <span
          aria-hidden
          className={cn(
            "absolute inset-y-1 right-[calc(var(--cell-end,0px)+0.25rem)] flex justify-end overflow-hidden rounded-sm",
            isHigh ? "bg-warning/15" : "bg-link/15",
          )}
          style={{
            width: `calc(${Math.min(1, total / full)} * (100% - 0.5rem - var(--cell-end, 0px)))`,
          }}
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

/** What keeps a terminal or page from running, or when a terminal was last active. */
function State({ node }: { node: ResourceNode }) {
  const { kind, isFrozen, isPending, lastActiveAt } = node;
  if (isPending && kind === "terminal") {
    // Either its worktree was not opened yet, or its shell has exited.
    return <span className="text-muted-foreground shrink-0">Not running</span>;
  }
  if (isPending || isFrozen) {
    const reason = isPending ? "Loads when you open it" : "Continues when you open it";
    return (
      <span
        className="text-link flex shrink-0 items-center gap-1"
        title={kind === "browserPage" ? reason : undefined}
      >
        <SnowflakeIcon className="size-3" aria-hidden />
        Frozen
      </span>
    );
  }
  return lastActiveAt ? <LastActive at={lastActiveAt} /> : null;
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

type LinksProps = { node: ResourceNode; isCursor: boolean } & Pick<
  ResourceTableProps,
  "highlighted" | "onReveal" | "onHighlight"
>;

/** Tags for the tabs that use the row, or the rows a tab uses. */
function Links({ node, isCursor, highlighted, onReveal, onHighlight }: LinksProps) {
  const tags = [
    ...(node.usedBy ?? []).map((tab) => ({
      key: tabKey(tab),
      label: tab.title,
      icon:
        tab.group === "browserPages" ? (
          <PageIcon tab={tab} />
        ) : (
          <FileTypeIcon filename={tab.title} className="size-3.5 shrink-0" />
        ),
      show: () => onReveal({ kind: "tab", tab }),
    })),
    ...(node.uses ?? []).map(({ id, label, languageServer }) => ({
      key: id,
      label,
      icon: languageServer ? (
        <FileTypeIcon filename={serverIconFile(languageServer)} className="size-3.5 shrink-0" />
      ) : (
        <GlobeIcon className="size-3.5 shrink-0" aria-hidden />
      ),
      show: undefined,
    })),
  ];
  const hidden = tags.slice(MAX_TAGS);
  return (
    <div className="flex min-w-0 items-center gap-1">
      {tags.slice(0, MAX_TAGS).map(({ key, label, icon, show }) => (
        <button
          key={key}
          type="button"
          disabled={!show}
          tabIndex={isCursor ? 0 : -1}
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
          {icon}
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
