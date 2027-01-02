import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { Input } from "@/components/ui/input";
import { getTreeActionForEvent } from "@/hooks/useTreeKeyboardNav";
import { buildHistoryTree } from "@/lib/resource-history-tree";
import {
  MAX_GROUP_ROWS,
  RESOURCES,
  RESOURCE_GROUPS,
  type Resource,
  type ResourceNode,
  type RevealTarget,
  type Sort,
  buildResourceTree,
  compareNodes,
  filterTree,
  flattenProcesses,
  isColumnShown,
  isGroupShown,
  matchesQuery,
  totalUsage,
} from "@/lib/resource-tree";
import { cn } from "@/lib/utils";
import { useMonitorTabs, useResourceUsage } from "@/queries/use-resource-usage";
import { useSettingsStore } from "@/store/settings-store";
import { useUIStore } from "@/store/ui";

import { GroupFilter } from "./GroupFilter";
import { HistoryOff } from "./HistoryBar";
import { HistoryPanel, useHistoryView } from "./HistoryPanel";
import { type StopKind, closeNodeTab, reveal, setNodeFrozen, stopNode } from "./resource-actions";
import { isSameSort, type ResourceRowData, ResourceTable, type SortKey } from "./ResourceTable";
import { RowMenu, type RowMenuState } from "./RowMenu";
import { Segments } from "./Segments";
import { UsageSummary } from "./UsageSummary";
import { useResourceNames } from "./use-resource-names";

type View = "tree" | "processes";
type Mode = "live" | "history";

const MODES: readonly { id: Mode; label: string }[] = [
  { id: "live", label: "Live" },
  { id: "history", label: "History" },
];
/** What the history keeps. */
const HISTORY_RESOURCES: readonly Resource[] = ["cpu", "memory"];

const VIEWS: readonly { id: View; label: string }[] = [
  { id: "tree", label: "By Worktree" },
  { id: "processes", label: "All Processes" },
];

/** Each view keeps its own order. The flat list is for finding a single heavy process. */
const INITIAL_SORTS: Record<Mode, Record<View, Sort>> = {
  live: {
    tree: { column: "cpu", descending: true },
    processes: { column: "cpu", own: true, descending: true },
  },
  history: {
    tree: { column: "cpu", descending: true },
    processes: { column: "cpu", descending: true },
  },
};

/** The order of a view. A column that is hidden cannot sort: the user would not see why. */
function visibleSort(chosen: Sort, initial: Sort, resources: readonly Resource[]): Sort {
  const { column } = chosen;
  if (column === "name" || column === "lastActive" || resources.includes(column)) return chosen;
  const [first] = resources;
  return first ? { ...initial, column: first } : { column: "name", descending: false };
}

/** The most rows the All Processes list shows. */
const MAX_FLAT_ROWS = 300;

/** How long the order stays fixed after a key was pressed on a row. */
export const KEY_HOLD_MS = 3000;

/** The kinds of row that start expanded. */
const OPEN_KINDS: ReadonlySet<ResourceNode["kind"]> = new Set([
  "project",
  "worktree",
  "sharedPageProcesses",
  "detached",
]);

/** What ends within this time of its terminal ended with it. */
const ENDED_TOGETHER_MS = 60_000;

const endedTogether = (node: ResourceNode, parent: ResourceNode | undefined) =>
  typeof node.endedAt === "number" &&
  typeof parent?.endedAt === "number" &&
  parent.endedAt - node.endedAt < ENDED_TOGETHER_MS;

interface ResourceMonitorProps {
  /** Called when the user goes to a tab or worktree. */
  onLeave: () => void;
  /**
   * Whether the filter field takes focus as it mounts: in the dialog, opened to look something up.
   * Not in the app panel, which takes focus only when asked, and mounts on startup when left open.
   */
  focusFilter?: boolean;
  /** In the app panel: the filter field takes the room left, so the controls stay on one row. */
  inPanel?: boolean;
}

/**
 * What everything Loxel runs uses, as a tree or a flat list. See docs/RESOURCE_MONITOR.md.
 */
export function ResourceMonitor({
  onLeave,
  focusFilter = true,
  inPanel = false,
}: ResourceMonitorProps) {
  const { data: usage, error, refetch } = useResourceUsage();
  const names = useResourceNames();
  const tabs = useMonitorTabs(usage, names.worktrees);

  const [mode, setMode] = useState<Mode>("live");
  const isHistory = mode === "history";
  const isRecorded = useSettingsStore((s) => s.resourceHistory);
  const history = useHistoryView(isHistory && isRecorded);
  const [view, setView] = useState<View>("tree");
  const [sorts, setSorts] = useState(INITIAL_SORTS);
  const offered = isHistory ? HISTORY_RESOURCES : RESOURCES;
  const shownColumns = useUIStore((s) => s.resourceMonitorShown);
  const resources = useMemo(
    () => offered.filter((id) => isColumnShown(shownColumns, id)),
    [offered, shownColumns],
  );
  const sort = useMemo(
    () => visibleSort(sorts[mode][view], INITIAL_SORTS[mode][view], resources),
    [sorts, mode, view, resources],
  );
  const groups = useUIStore((s) => s.resourceMonitorGroups);
  const hidden = useMemo(
    () => new Set(RESOURCE_GROUPS.map(({ id }) => id).filter((id) => !isGroupShown(groups, id))),
    [groups],
  );
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  /** Rows the user expanded or collapsed. */
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [menu, setMenu] = useState<RowMenuState | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** True while the pointer is on the rows. The order is then fixed, so a click hits the right row. */
  const [isHeld, setIsHeld] = useState(false);
  /** True for a moment after a key was pressed on a row, for the same reason. */
  const [isKeyHeld, setIsKeyHeld] = useState(false);
  const keyHoldTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const isFixed = isHeld || isKeyHeld || menu !== null;
  const places = useRef(new Map<string, number>());
  const filterRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTableSectionElement>(null);

  const tree = useMemo(() => {
    if (isHistory) return buildHistoryTree(history.rows ?? [], { names, tabs, hidden });
    return usage ? buildResourceTree(usage, { names, tabs, pages: usage.pages, hidden }) : [];
  }, [isHistory, history.rows, usage, names, tabs, hidden]);

  const loxel = useMemo(() => usage && totalUsage(usage), [usage]);

  const rows = useMemo(() => {
    const held = isFixed ? places.current : null;
    const inOrder = (nodes: readonly ResourceNode[]) => {
      const sorted = nodes.toSorted((a, b) => compareNodes(a, b, sort));
      if (!held) return sorted;
      // New rows go below the existing ones.
      const placeOf = ({ id }: ResourceNode) => held.get(id) ?? Number.POSITIVE_INFINITY;
      const there = sorted.filter(({ id }) => held.has(id));
      const since = sorted.filter(({ id }) => !held.has(id));
      return [...there.toSorted((a, b) => placeOf(a) - placeOf(b)), ...since];
    };
    if (view === "processes") {
      const matching = flattenProcesses(tree).filter(
        ({ node, place }) => matchesQuery(node, query) || place.toLowerCase().includes(query),
      );
      const byId = new Map(matching.map((row) => [row.node.id, row]));
      return inOrder([...byId.values()].map(({ node }) => node))
        .slice(0, MAX_FLAT_ROWS)
        .map((node): ResourceRowData => ({
          node,
          depth: 0,
          isOpen: null,
          place: byId.get(node.id)?.place,
          avatar: byId.get(node.id)?.avatar,
        }));
    }
    const visible: ResourceRowData[] = [];
    const visit = (
      nodes: readonly ResourceNode[],
      depth: number,
      parent?: ResourceNode,
      limit?: number,
    ) => {
      for (const listed of inOrder(nodes).slice(0, limit)) {
        // Said once for a terminal and the programs that ended with it.
        const node = endedTogether(listed, parent) ? { ...listed, endedAt: null } : listed;
        // A filter opens the rows above its matches.
        const startsOpen =
          OPEN_KINDS.has(node.kind) || (query !== "" && !matchesQuery(node, query));
        const isOpen = startsOpen !== toggled.has(node.id);
        visible.push({ node, depth, isOpen: node.children.length > 0 ? isOpen : null });
        if (isOpen)
          visit(
            node.children,
            depth + 1,
            listed,
            node.kind === "group" ? MAX_GROUP_ROWS : undefined,
          );
      }
    };
    visit(query === "" ? tree : filterTree(tree, query), 0);
    return visible;
  }, [tree, view, sort, toggled, isFixed, query]);

  // Fix the place of rows that appeared while the order is fixed.
  useEffect(() => {
    if (!isFixed) return;
    for (const { node } of rows) {
      if (!places.current.has(node.id)) places.current.set(node.id, places.current.size);
    }
  }, [rows, isFixed]);

  const keepPlaces = useCallback(() => {
    places.current = new Map(rows.map(({ node }, index) => [node.id, index]));
  }, [rows]);

  const hold = useCallback(
    (held: boolean) => {
      if (held) keepPlaces();
      setIsHeld(held);
    },
    [keepPlaces],
  );

  const releaseKeys = useCallback(() => {
    clearTimeout(keyHoldTimer.current);
    setIsKeyHeld(false);
  }, []);
  const holdForKeys = useCallback(() => {
    keepPlaces();
    setIsKeyHeld(true);
    clearTimeout(keyHoldTimer.current);
    keyHoldTimer.current = setTimeout(releaseKeys, KEY_HOLD_MS);
  }, [keepPlaces, releaseKeys]);
  useEffect(() => () => clearTimeout(keyHoldTimer.current), []);

  // A modal dialog moves the focus when it opens, and only looks for the HTML attribute. React's
  // autoFocus does not set it.
  useLayoutEffect(() => {
    if (focusFilter) filterRef.current?.setAttribute("autofocus", "");
  }, [focusFilter]);

  const enterTable = (e: KeyboardEvent) => {
    if (getTreeActionForEvent(e) !== "tree.focusNext") return;
    const first = bodyRef.current?.firstElementChild;
    if (!(first instanceof HTMLElement)) return;
    e.preventDefault();
    holdForKeys();
    first.focus();
  };

  const toggle = useCallback((id: string) => {
    setToggled((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }, []);

  const sortBy = useCallback(
    ({ column, own, peak }: SortKey) => {
      setIsHeld(false);
      releaseKeys();
      const isSame = isSameSort(sort, { column, own, peak });
      const descending = isSame ? !sort.descending : column !== "name";
      setSorts((all) => ({
        ...all,
        [mode]: { ...all[mode], [view]: { column, own, peak, descending } },
      }));
    },
    [mode, view, sort, releaseKeys],
  );

  const openMenu = useCallback((e: MouseEvent, node: ResourceNode) => {
    e.preventDefault();
    setMenu({ node, x: e.clientX, y: e.clientY, dialog: e.currentTarget.closest("dialog") });
  }, []);

  // A press outside the menu closes it, which gives the focus back to the row. The `mousedown` that
  // follows would then move the focus to the dialog.
  const isMenuOpen = menu !== null;
  useEffect(() => {
    if (!isMenuOpen) return;
    const keepFocus = () => {
      window.addEventListener("mousedown", (e) => e.preventDefault(), {
        capture: true,
        once: true,
      });
    };
    window.addEventListener("pointerdown", keepFocus, true);
    return () => window.removeEventListener("pointerdown", keepFocus, true);
  }, [isMenuOpen]);

  const show = useCallback(
    (target: RevealTarget) => {
      onLeave();
      void reveal(target);
    },
    [onLeave],
  );

  const showFailure = useCallback((err: unknown) => {
    setFailure(err instanceof Error ? err.message : String(err));
  }, []);

  const stop = useCallback(
    (node: ResourceNode, kind: StopKind) => {
      setFailure(null);
      if (kind === "closeTab") {
        onLeave();
        void closeNodeTab(node);
        return;
      }
      stopNode(node, kind).catch(showFailure);
    },
    [onLeave, showFailure],
  );

  // Live, the table waits for the second sample, the first with CPU use, which it is sorted by at
  // first: shown at the first, its rows would all move as the CPU use came in.
  const isReady = isHistory
    ? history.rows !== undefined
    : usage !== undefined && usage.machine.cpuPercent !== null;

  const setFrozen = useCallback(
    (node: ResourceNode, isFrozen: boolean) => {
      setFailure(null);
      setNodeFrozen(node, isFrozen)
        .then(() => refetch())
        .catch(showFailure);
    },
    [refetch, showFailure],
  );

  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-xs">
        <Segments label="Time" options={MODES} value={mode} onChange={setMode} />
        <Segments label="View" options={VIEWS} value={view} onChange={setView} />
        <Input
          ref={filterRef}
          type="search"
          autoFocus={focusFilter}
          aria-label="Filter"
          placeholder={isHistory ? "Filter by name" : "Filter by name or command"}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={enterTable}
          // In the panel it takes the room left, so the controls stay on one row
          className={cn("h-7 px-2 text-xs", inPanel ? "w-auto min-w-32 flex-1" : "w-56")}
        />
        <GroupFilter className="ml-auto" />
      </div>
      {(failure ?? error) && (
        <p role="alert" className="text-destructive shrink-0 px-5 py-2 text-xs">
          {failure ?? "Could not read what the processes use. Trying again…"}
        </p>
      )}
      {isHistory && !isRecorded ? (
        <HistoryOff />
      ) : isReady && rows.length === 0 ? (
        <p className="text-muted-foreground p-5 text-xs">
          {query !== ""
            ? `Nothing matches “${filter.trim()}”.`
            : isHistory && history.rows?.length === 0
              ? "Nothing was recorded in this time."
              : "Everything is filtered out."}
        </p>
      ) : isReady ? (
        <ResourceTable
          rows={rows}
          resources={resources}
          isHistory={isHistory}
          offered={offered}
          sort={sort}
          highlighted={highlighted}
          onSort={sortBy}
          onToggle={toggle}
          onReveal={show}
          menuRow={menu?.node.id ?? null}
          onMenu={openMenu}
          onHighlight={setHighlighted}
          onHold={hold}
          bodyRef={bodyRef}
          onRowKey={holdForKeys}
          onLeaveTop={() => filterRef.current?.focus()}
        />
      ) : (
        <p className="text-muted-foreground p-5 text-xs">Reading processes…</p>
      )}
      {isHistory
        ? isRecorded && <HistoryPanel view={history} boxed={inPanel} />
        : usage && loxel && <UsageSummary loxel={loxel} machine={usage.machine} boxed={inPanel} />}
      {menu && (
        <RowMenu
          menu={menu}
          resources={resources}
          onClose={() => setMenu(null)}
          onReveal={show}
          onSetFrozen={setFrozen}
          onStop={stop}
        />
      )}
    </>
  );
}
