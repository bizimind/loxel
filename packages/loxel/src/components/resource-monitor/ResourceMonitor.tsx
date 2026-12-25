import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { MachineUsage } from "@/api/resource-usage-model";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { formatBytes, formatCpu } from "@/lib/format-usage";
import {
  MAX_GROUP_ROWS,
  type MonitorTab,
  type ResourceNode,
  type Sort,
  type SortColumn,
  buildResourceTree,
  compareNodes,
  filterTree,
  flattenProcesses,
  matchesQuery,
} from "@/lib/resource-tree";
import { cn } from "@/lib/utils";
import { useMonitorTabs, useResourceUsage } from "@/queries/use-resource-usage";

import { type StopKind, showMonitorTab, stopNode } from "./resource-actions";
import { type ResourceRowData, ResourceTable } from "./ResourceTable";
import { useResourceNames } from "./use-resource-names";

type View = "tree" | "processes";

const VIEWS: readonly { id: View; label: string }[] = [
  { id: "tree", label: "By Worktree" },
  { id: "processes", label: "All Processes" },
];

/** The most rows the All Processes list shows. */
const MAX_FLAT_ROWS = 300;

/** The kinds of row that start expanded. */
const OPEN_KINDS: ReadonlySet<ResourceNode["kind"]> = new Set(["project", "worktree", "detached"]);

function machineSummary({
  cpuPercent,
  cores,
  memoryUsedBytes,
  memoryTotalBytes,
  swapUsedBytes,
}: MachineUsage): string {
  const cpu = cpuPercent === null ? "…" : `${Math.round(cpuPercent)}%`;
  const memory = memoryUsedBytes === null ? "" : `${formatBytes(memoryUsedBytes)} of `;
  return [
    `CPU ${cpu} of ${cores} cores`,
    `Memory ${memory}${formatBytes(memoryTotalBytes)}`,
    ...(swapUsedBytes ? [`Swap ${formatBytes(swapUsedBytes)}`] : []),
  ].join(" · ");
}

function totalSummary(tree: readonly ResourceNode[]): string {
  const cpu = tree.reduce((sum, { total }) => sum + (total.cpu ?? 0), 0);
  const memory = tree.reduce((sum, { total }) => sum + total.memory, 0);
  return `CPU ${formatCpu(cpu)} of a core · Memory ${formatBytes(memory)}`;
}

interface ResourceMonitorProps {
  /** Called when the user goes to a tab. */
  onLeave: () => void;
}

/**
 * CPU and memory of everything Loxel runs, as a tree or a flat list. See docs/RESOURCE_MONITOR.md.
 */
export function ResourceMonitor({ onLeave }: ResourceMonitorProps) {
  const { data: usage, error } = useResourceUsage();
  const tabs = useMonitorTabs(usage);
  const names = useResourceNames();

  const [view, setView] = useState<View>("tree");
  const [sort, setSort] = useState<Sort>({ column: "cpu", descending: true });
  const [showAllTabs, setShowAllTabs] = useState(false);
  const [filter, setFilter] = useState("");
  const query = filter.trim().toLowerCase();
  /** Rows the user expanded or collapsed. */
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** True while the pointer is on the rows. The order is then fixed, so a click hits the right row. */
  const [isHeld, setIsHeld] = useState(false);
  const places = useRef(new Map<string, number>());

  const tree = useMemo(
    () => (usage ? buildResourceTree(usage, { names, tabs, showAllTabs }) : []),
    [usage, names, tabs, showAllTabs],
  );

  const rows = useMemo(() => {
    const held = isHeld ? places.current : null;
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
    const visit = (nodes: readonly ResourceNode[], depth: number, limit?: number) => {
      for (const node of inOrder(nodes).slice(0, limit)) {
        // A filter opens the rows above its matches.
        const startsOpen =
          OPEN_KINDS.has(node.kind) || (query !== "" && !matchesQuery(node, query));
        const isOpen = startsOpen !== toggled.has(node.id);
        visible.push({ node, depth, isOpen: node.children.length > 0 ? isOpen : null });
        if (isOpen)
          visit(node.children, depth + 1, node.kind === "group" ? MAX_GROUP_ROWS : undefined);
      }
    };
    visit(query === "" ? tree : filterTree(tree, query), 0);
    return visible;
  }, [tree, view, sort, toggled, isHeld, query]);

  // Fix the place of rows that appeared while the order is fixed.
  useEffect(() => {
    if (!isHeld) return;
    for (const { node } of rows) {
      if (!places.current.has(node.id)) places.current.set(node.id, places.current.size);
    }
  }, [rows, isHeld]);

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

  const sortBy = useCallback((column: SortColumn) => {
    // Own use is easier to compare in the flat list.
    if (column === "ownCpu" || column === "ownMemory") setView("processes");
    setIsHeld(false);
    setSort((now) => ({
      column,
      descending: now.column === column ? !now.descending : column !== "name",
    }));
  }, []);

  const show = useCallback(
    (tab: MonitorTab) => {
      onLeave();
      void showMonitorTab(tab);
    },
    [onLeave],
  );

  const stop = useCallback((node: ResourceNode, kind: StopKind) => {
    setFailure(null);
    stopNode(node, kind).catch((err: unknown) => {
      setFailure(err instanceof Error ? err.message : String(err));
    });
  }, []);

  return (
    <>
      <div className="border-border flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-b px-5 py-2.5 text-xs">
        <div role="group" aria-label="View" className="bg-foreground/6 flex rounded-md p-0.5">
          {VIEWS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={view === id}
              onClick={() => setView(id)}
              className={cn(
                "rounded px-2.5 py-1 transition-colors",
                view === id
                  ? "bg-background text-foreground shadow-sm"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <Input
          type="search"
          autoFocus
          aria-label="Filter"
          placeholder="Filter by name or command"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-7 w-56 px-2 text-xs"
        />
        {view === "tree" && (
          <label className="text-muted-foreground flex items-center gap-2">
            <Switch
              checked={showAllTabs}
              onCheckedChange={setShowAllTabs}
              aria-label="Show all tabs"
            />
            Show all tabs
          </label>
        )}
        {usage && (
          <dl className="text-muted-foreground ml-auto grid grid-cols-[auto_auto] gap-x-2 tabular-nums">
            <dt>In Loxel</dt>
            <dd className="text-foreground">{totalSummary(tree)}</dd>
            <dt>This computer</dt>
            <dd>{machineSummary(usage.machine)}</dd>
          </dl>
        )}
      </div>
      {(failure ?? error) && (
        <p role="alert" className="text-destructive shrink-0 px-5 py-2 text-xs">
          {failure ?? "Could not read what the processes use. Trying again…"}
        </p>
      )}
      {usage && rows.length === 0 ? (
        <p className="text-muted-foreground p-5 text-xs">Nothing matches “{filter.trim()}”.</p>
      ) : usage ? (
        <ResourceTable
          rows={rows}
          sort={sort}
          highlighted={highlighted}
          onSort={sortBy}
          onToggle={toggle}
          onShowTab={show}
          onStop={stop}
          onHighlight={setHighlighted}
          onHold={hold}
        />
      ) : (
        <p className="text-muted-foreground p-5 text-xs">Reading processes…</p>
      )}
    </>
  );
}
