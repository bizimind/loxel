import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Input } from "@/components/ui/input";
import { buildHistoryTree } from "@/lib/resource-history-tree";
import {
  MAX_GROUP_ROWS,
  type MonitorTab,
  RESOURCES,
  RESOURCE_GROUPS,
  type Resource,
  type ResourceNode,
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
import { useMonitorTabs, useResourceUsage } from "@/queries/use-resource-usage";
import { useSettingsStore } from "@/store/settings-store";
import { useUIStore } from "@/store/ui";

import { GroupFilter } from "./GroupFilter";
import { HistoryOff } from "./HistoryBar";
import { HistoryPanel, useHistoryView } from "./HistoryPanel";
import { type StopKind, setNodeFrozen, showMonitorTab, stopNode } from "./resource-actions";
import { isSameSort, type ResourceRowData, ResourceTable, type SortKey } from "./ResourceTable";
import { hasRowMenu, RowMenu, type RowMenuState } from "./RowMenu";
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
  /** Called when the user goes to a tab. */
  onLeave: () => void;
}

/**
 * What everything Loxel runs uses, as a tree or a flat list. See docs/RESOURCE_MONITOR.md.
 */
export function ResourceMonitor({ onLeave }: ResourceMonitorProps) {
  const { data: usage, error, refetch } = useResourceUsage();
  const tabs = useMonitorTabs(usage);
  const names = useResourceNames();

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
  const isFixed = isHeld || menu !== null;
  const places = useRef(new Map<string, number>());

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

  const hold = useCallback(
    (held: boolean) => {
      if (held) places.current = new Map(rows.map(({ node }, index) => [node.id, index]));
      setIsHeld(held);
    },
    [rows],
  );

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
      const isSame = isSameSort(sort, { column, own, peak });
      const descending = isSame ? !sort.descending : column !== "name";
      setSorts((all) => ({
        ...all,
        [mode]: { ...all[mode], [view]: { column, own, peak, descending } },
      }));
    },
    [mode, view, sort],
  );

  const openMenu = useCallback((e: MouseEvent, node: ResourceNode) => {
    e.preventDefault();
    // The history only leads to a tab. What still runs is acted on in the live monitor.
    const { tab } = node;
    if (!hasRowMenu(node) || (node.peak !== undefined && !tab)) return;
    setMenu({ node, x: e.clientX, y: e.clientY, dialog: e.currentTarget.closest("dialog") });
  }, []);

  const show = useCallback(
    (tab: MonitorTab) => {
      onLeave();
      void showMonitorTab(tab);
    },
    [onLeave],
  );

  const showFailure = useCallback((err: unknown) => {
    setFailure(err instanceof Error ? err.message : String(err));
  }, []);

  const stop = useCallback(
    (node: ResourceNode, kind: StopKind) => {
      setFailure(null);
      stopNode(node, kind).catch(showFailure);
    },
    [showFailure],
  );

  const isReady = isHistory ? history.rows !== undefined : usage !== undefined;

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
      <div className="border-border flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b px-5 py-2.5 text-xs">
        <Segments label="Time" options={MODES} value={mode} onChange={setMode} />
        <Segments label="View" options={VIEWS} value={view} onChange={setView} />
        <Input
          type="search"
          autoFocus
          aria-label="Filter"
          placeholder={isHistory ? "Filter by name" : "Filter by name or command"}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-7 w-56 px-2 text-xs"
        />
        <GroupFilter className="ml-auto" />
      </div>
      {isHistory
        ? isRecorded && <HistoryPanel view={history} />
        : usage && loxel && <UsageSummary loxel={loxel} machine={usage.machine} />}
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
          onShowTab={show}
          menuRow={menu?.node.id ?? null}
          onMenu={openMenu}
          onHighlight={setHighlighted}
          onHold={hold}
        />
      ) : (
        <p className="text-muted-foreground p-5 text-xs">Reading processes…</p>
      )}
      {menu && (
        <RowMenu
          menu={menu}
          onClose={() => setMenu(null)}
          onShowTab={show}
          onSetFrozen={setFrozen}
          onStop={stop}
        />
      )}
    </>
  );
}
