/**
 * Builds the rows of the Resource Monitor's history from the server's answer
 * (`api/resource-history-model.ts`), in the shape of the live tree (`resource-tree.ts`): each row's
 * `total` is the average, and `peak` the most it used at once.
 */
import { FINISHED_COMMANDS, type HistoryUsageRow } from "@/api/resource-history-model";

import {
  container,
  folderName,
  LOXEL_PARTS,
  type MonitorTab,
  NOTHING,
  placed,
  placeInternals,
  type Places,
  projectNodes,
  type ResourceGroup,
  type ResourceNames,
  type ResourceNode,
  type Usage,
  withPlaces,
} from "./resource-tree";

export interface HistoryTreeOptions {
  names: ResourceNames;
  /** The tabs open now. Terminals have their titles from these, since titles are not kept. */
  tabs: readonly MonitorTab[];
  /** The groups to leave out. */
  hidden: ReadonlySet<ResourceGroup>;
}

const usageOf = (cpu: number, memory: number): Usage => ({ ...NOTHING, cpu, memory });

const averageOf = ({ cpu, memory }: HistoryUsageRow) => usageOf(cpu, memory);
const peakOf = ({ cpuPeak, memoryPeak }: HistoryUsageRow) => usageOf(cpuPeak, memoryPeak);

/** The programs named in the row of a terminal that has ended. */
const MAX_NAMED_PROGRAMS = 3;

const programsKey = ({ kind, worktreePath, name }: HistoryUsageRow) =>
  JSON.stringify([kind, worktreePath, name]);

/** A row for an entity with nothing below it. */
function leaf(
  row: HistoryUsageRow,
  node: Pick<ResourceNode, "id" | "kind" | "label"> & Partial<ResourceNode>,
): ResourceNode {
  const total = averageOf(row);
  return { total, own: total, peak: peakOf(row), children: [], size: 1, ...node };
}

function programNode(row: HistoryUsageRow): ResourceNode {
  const id = `program:${programsKey(row)}:${row.program}`;
  if (row.program === FINISHED_COMMANDS) {
    return leaf(row, {
      id,
      kind: "group",
      label: "Short commands",
      detail: "too brief to be listed",
      hint: "Commands that ended before they could be measured one by one. Many of them can mean that something runs in a loop.",
    });
  }
  return leaf(row, { id, kind: "process", label: row.program ?? "", endedAt: row.endedAt });
}

function terminalNode(
  row: HistoryUsageRow,
  programs: readonly HistoryUsageRow[],
  tab: MonitorTab | undefined,
): ResourceNode {
  const heaviest = programs
    .filter(({ program }) => program !== FINISHED_COMMANDS)
    .toSorted((a, b) => b.cpu - a.cpu || b.memory - a.memory)
    .slice(0, MAX_NAMED_PROGRAMS)
    .map(({ program }) => program);
  return leaf(row, {
    // With its worktree, since it can have been in two of them.
    id: `terminal:${programsKey(row)}`,
    kind: "terminal",
    label: tab?.title || "Terminal",
    own: null,
    children: programs.map(programNode),
    endedAt: row.endedAt,
    ...(!tab && heaviest.length > 0 ? { detail: heaviest.join(", ") } : {}),
    ...(tab ? { tab } : {}),
  });
}

export function buildHistoryTree(
  rows: readonly HistoryUsageRow[],
  { names, tabs, hidden }: HistoryTreeOptions,
): ResourceNode[] {
  const places: Places = new Map();
  const internals: Places = new Map();
  const loxel: ResourceNode[] = [];
  const detached: ResourceNode[] = [];
  /** The peaks of the rows that add up others, by the id of the row. */
  const peaks = new Map<string, Usage>();
  const programsOf = Map.groupBy(
    rows.filter(({ program }) => program !== null),
    programsKey,
  );
  const tabOf = new Map(tabs.map((tab) => [tab.terminalId, tab]));

  for (const row of rows) {
    const { kind, worktreePath, name, program } = row;
    const place = (node: ResourceNode) => {
      if (worktreePath === null) loxel.push(node);
      else placed(internals, worktreePath, node);
    };
    if (kind === "detached") {
      if (hidden.has("detached")) continue;
      if (program === null) {
        if (worktreePath === null) peaks.set("detached", peakOf(row));
        continue;
      }
      const from =
        worktreePath && (names.worktree(worktreePath)?.label ?? folderName(worktreePath));
      detached.push({ ...programNode(row), ...(from ? { detail: `from ${from}` } : {}) });
      continue;
    }
    if (program !== null) continue;
    switch (kind) {
      case "project": {
        const projectId = worktreePath && names.worktree(worktreePath)?.projectId;
        if (projectId) peaks.set(`project:${projectId}`, peakOf(row));
        break;
      }
      case "worktree":
        peaks.set(worktreePath === null ? "home" : `worktree:${worktreePath}`, peakOf(row));
        break;
      case "terminal": {
        if (hidden.has("terminals") || name === null) break;
        const programs = programsOf.get(programsKey(row)) ?? [];
        placed(places, worktreePath, terminalNode(row, programs, tabOf.get(name)));
        break;
      }
      case "languageServer":
        if (hidden.has("languageServers") || name === null) break;
        place(
          leaf(row, {
            id: `server:${programsKey(row)}`,
            kind: "languageServer",
            label: names.languageServer(name)?.name ?? name,
            languageServer: { name, worktreePath },
            endedAt: row.endedAt,
          }),
        );
        break;
      case "tool":
        if (hidden.has("tools") || name === null) break;
        place(leaf(row, { id: `tool:${programsKey(row)}`, kind: "tool", label: name }));
        break;
      case "loxel": {
        if (name === null) {
          peaks.set("loxel", peakOf(row));
          break;
        }
        const label = LOXEL_PARTS.find(([part]) => part === name)?.[1] ?? name;
        loxel.push(leaf(row, { id: `loxel:${name}`, kind: "process", label }));
        break;
      }
      default: {
        const _exhaustive: never = kind;
        throw new Error(`Unknown kind: ${String(_exhaustive)}`);
      }
    }
  }

  placeInternals(places, internals);
  const tree = [
    ...projectNodes(places, names),
    ...(detached.length > 0
      ? [container({ id: "detached", kind: "detached", label: "Detached" }, detached)]
      : []),
    ...(hidden.has("loxel") || loxel.length === 0
      ? []
      : [container({ id: "loxel", kind: "loxel", label: "Loxel itself" }, loxel)]),
  ];
  // The kept peak of a worktree covers all that is in it, so it would not match what is listed.
  const isPartial = (["terminals", "languageServers", "tools"] as const).some((g) => hidden.has(g));
  const withPeaks = (node: ResourceNode): ResourceNode =>
    node.peak !== undefined
      ? node
      : {
          ...node,
          peak: (!isPartial && peaks.get(node.id)) || null,
          children: node.children.map(withPeaks),
        };
  return withPlaces(tree.map(withPeaks));
}
