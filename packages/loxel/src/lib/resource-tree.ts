/**
 * Builds the Resource Monitor's rows from the server's report (`api/resource-usage-model.ts`):
 * project > worktree > terminal, language server, tool or browser page > processes. Each process is
 * counted once. What several tabs use, a language server or a process that browser pages share, has
 * a row of its own that links to them, and they get none of its use.
 */
import type {
  ProcessIdentity,
  ProcessUsage,
  ResourceUsage,
  TerminalUsage,
  ToolUsage,
} from "@/api/resource-usage-model";
import type { BrowserPageProcesses } from "@/electron/browser-page-protocol";

/** This many processes of one name, side by side or nested in a chain, share one row. */
const MIN_GROUP_SIZE = 4;
/** Rows and dialogs show this much of a command line. */
const MAX_DETAIL_LENGTH = 400;
/** The most processes the tree lists for a group, which can have thousands. */
export const MAX_GROUP_ROWS = 50;

/** What the monitor measures. Each has a column. */
export const RESOURCES = ["cpu", "memory", "disk"] as const;
export type Resource = (typeof RESOURCES)[number];

/** The columns the user can show and hide. The name is always shown. */
export type ColumnId = Resource | "links";
/** Hidden until the user shows them: they are near zero for most rows. */
const DEFAULT_HIDDEN_COLUMNS: readonly ColumnId[] = ["disk"];

/** `chosen` has the columns the user showed or hid. The others keep their default. */
export function isColumnShown(
  chosen: Readonly<Partial<Record<ColumnId, boolean>>>,
  id: ColumnId,
): boolean {
  return chosen[id] ?? !DEFAULT_HIDDEN_COLUMNS.includes(id);
}

export interface Usage {
  /** Percent of one core. Null if not measured yet. */
  cpu: number | null;
  /** The part of `cpu` from commands that have ended, most too short to be listed. */
  finishedCpu: number;
  memory: number;
  /** Bytes per second. Null if not measured yet, or if it cannot be read. */
  disk: { read: number; written: number } | null;
}

/** The one number that stands for a resource in its column. */
export function amountOf(usage: Usage, resource: Resource): number | null {
  if (resource === "disk") return usage.disk && usage.disk.read + usage.disk.written;
  return usage[resource];
}

/** What the user can hide from the monitor. */
export const RESOURCE_GROUPS = [
  { id: "terminals", label: "Terminals" },
  { id: "languageServers", label: "Language Servers" },
  { id: "tools", label: "Git & Other Tools" },
  { id: "editors", label: "Editors" },
  { id: "browserPages", label: "Browser Pages" },
  { id: "diffs", label: "Diffs" },
  { id: "detached", label: "Detached Processes" },
  { id: "loxel", label: "Loxel Itself" },
  { id: "emptyWorktrees", label: "Empty Worktrees" },
] as const;
export type ResourceGroup = (typeof RESOURCE_GROUPS)[number]["id"];
/** Hidden until the user shows them: these tabs have no process of their own. */
export const DEFAULT_HIDDEN_GROUPS: readonly ResourceGroup[] = ["editors", "diffs"];

/** The groups the user showed or hid. The others keep their default. */
export type GroupChoices = Readonly<Partial<Record<ResourceGroup, boolean>>>;

export function isGroupShown(chosen: GroupChoices, id: ResourceGroup): boolean {
  return chosen[id] ?? !DEFAULT_HIDDEN_GROUPS.includes(id);
}

/** A tab open in one of Loxel's windows. */
export interface MonitorTab {
  /** Null for a Home tab. */
  worktreePath: string | null;
  windowId: string;
  /** Its id in that window's layout. */
  id: string;
  title: string;
  group: ResourceGroup;
  terminalId?: string;
  /** The language of the file it edits. */
  language?: string;
  /** The address of a browser page. */
  url?: string;
  faviconUrl?: string;
}

/** Where "Reveal" takes the user. The path is null for Home. */
export type RevealTarget =
  | { kind: "tab"; tab: MonitorTab }
  | { kind: "worktree"; path: string | null };

export type ResourceNodeKind =
  | "project"
  | "worktree"
  | "terminal"
  | "languageServer"
  | "tool"
  | "tab"
  | "browserPage"
  | "sharedPageProcess"
  | "sharedPageProcesses"
  | "process"
  | "group"
  | "internals"
  | "loxel"
  | "detached";

export type Avatar =
  | { kind: "project"; id: string; name: string }
  | { kind: "worktree"; name: string };

export interface ResourceNode {
  id: string;
  kind: ResourceNodeKind;
  label: string;
  /** Muted text after the label, such as the command line. */
  detail?: string;
  /** Shown when the pointer is on `detail`, in place of all of it. */
  hint?: string;
  /** The process the row stands for. Unset for a row of several, or of none. */
  pid?: number;
  /** The command line of a process. `detail` is shortened for display. */
  command?: string;
  /** The known program (`TERMINAL_PROGRAMS`) of a process, or of all of a group. */
  program?: string;
  /** The row and everything below it. */
  total: Usage;
  /** The row alone. Null if the row is not a process. */
  own: Usage | null;
  children: ResourceNode[];
  /**
   * In the history, the most it used at once, while `total` is the average. Null if it is not known,
   * and unset in the live monitor.
   */
  peak?: Usage | null;
  /** In the history, when it ended, in ms since the epoch. Null if it still runs. */
  endedAt?: number | null;
  /** The tab the row stands for, or that a detached process was started in. */
  tab?: MonitorTab;
  /** What "Reveal" shows: the closest tab or worktree the row is in. Unset if there is none. */
  target?: RevealTarget;
  /** The tabs that use it. */
  usedBy?: MonitorTab[];
  /**
   * The rows of what a tab uses together with others. `languageServer` is its name on the server,
   * and unset for a process that browser pages share.
   */
  uses?: { id: string; label: string; languageServer?: string }[];
  /** Whether it is something Loxel runs for itself, rather than what the user opened. */
  isInternal?: boolean;
  /** The number of processes in a group. */
  count?: number;
  /** The number of processes in the row and below it. */
  size: number;
  /** The processes that "Close" ends. Unset if the row cannot be ended. */
  processes?: ProcessIdentity[];
  /** What the sidebar's icon of a project or worktree is made from. */
  avatar?: Avatar;
  terminalId?: string;
  /** Whether a window has the terminal open. */
  isShown?: boolean;
  /** Whether the user froze the terminal, or Loxel the browser page. */
  isFrozen?: boolean;
  /** A terminal without a shell, or a browser page that loads once the user opens its tab. */
  isPending?: boolean;
  languageServer?: { name: string; worktreePath: string | null };
  lastActiveAt?: number | null;
}

export interface WorktreeNames {
  projectId: string;
  project: string;
  label: string;
  projectAvatar: Avatar;
  avatar: Avatar;
}

/** Looks up the names to show for paths and server names. */
export interface ResourceNames {
  /** Null if the worktree is in no known project. */
  worktree: (path: string) => WorktreeNames | null;
  /** The paths of all known worktrees. */
  worktrees: readonly string[];
  languageServer: (name: string) => { name: string; languageIds: readonly string[] } | undefined;
}

export interface ResourceTreeOptions {
  names: ResourceNames;
  tabs: readonly MonitorTab[];
  /** The browser pages of every window. */
  pages: readonly BrowserPageProcesses[];
  /** The groups to leave out. */
  hidden: ReadonlySet<ResourceGroup>;
}

export const NOTHING: Usage = { cpu: null, finishedCpu: 0, memory: 0, disk: null };

function add(a: Usage, b: Usage): Usage {
  return {
    cpu: a.cpu === null && b.cpu === null ? null : (a.cpu ?? 0) + (b.cpu ?? 0),
    finishedCpu: a.finishedCpu + b.finishedCpu,
    memory: a.memory + b.memory,
    disk:
      a.disk && b.disk
        ? { read: a.disk.read + b.disk.read, written: a.disk.written + b.disk.written }
        : (a.disk ?? b.disk),
  };
}

function sumUsage(usages: readonly Usage[]): Usage {
  return usages.reduce(add, NOTHING);
}

const ownUsage = ({ cpuPercent, memoryBytes, disk }: ProcessUsage): Usage => ({
  cpu: cpuPercent,
  finishedCpu: 0,
  memory: memoryBytes,
  disk,
});

/** The use of `process`, of the commands it started that have ended, and of `children`. */
function totalOf(process: ProcessUsage, children: readonly ResourceNode[] = []): Usage {
  const { finishedCpuPercent } = process;
  const finished = { ...NOTHING, cpu: finishedCpuPercent, finishedCpu: finishedCpuPercent ?? 0 };
  return sumUsage([ownUsage(process), finished, ...children.map(({ total }) => total)]);
}

const sizeOf = (nodes: readonly ResourceNode[]) =>
  nodes.reduce((count, { size }) => count + size, 0);

/** A row that adds up its children. */
export function container(
  node: Pick<ResourceNode, "id" | "kind" | "label"> & Partial<ResourceNode>,
  children: ResourceNode[],
): ResourceNode {
  return {
    own: null,
    ...node,
    children,
    total: sumUsage(children.map(({ total }) => total)),
    size: sizeOf(children),
  };
}

// -- Processes --

/** Leaves out the start time, because it can vary by a second between samples on Linux. */
const processId = ({ pid }: ProcessIdentity) => `process:${pid}`;

/** Loxel's own processes cannot be ended. Language servers are restarted instead. */
function canEnd({ owner }: ProcessUsage): boolean {
  return owner.kind === "terminal" || owner.kind === "detached";
}

function processNode(process: ProcessUsage, children: ResourceNode[]): ResourceNode {
  const { pid, started, name, command, program } = process;
  return {
    id: processId(process),
    kind: "process",
    label: name,
    ...(command && command !== name ? { detail: command.slice(0, MAX_DETAIL_LENGTH) } : {}),
    pid,
    command,
    ...(program ? { program } : {}),
    own: ownUsage(process),
    total: totalOf(process, children),
    children,
    size: 1 + sizeOf(children),
    ...(canEnd(process) ? { processes: [{ pid, started }] } : {}),
  };
}

/** The processes of one owner, as trees. */
class ProcessForest {
  private readonly childrenOf = new Map<number, ProcessUsage[]>();
  readonly tops: ProcessUsage[] = [];

  constructor(processes: readonly ProcessUsage[]) {
    const listed = new Set(processes.map(({ pid }) => pid));
    for (const process of processes) {
      if (process.parent === null || !listed.has(process.parent)) {
        this.tops.push(process);
        continue;
      }
      const siblings = this.childrenOf.get(process.parent);
      if (siblings) siblings.push(process);
      else this.childrenOf.set(process.parent, [process]);
    }
  }

  children(process: ProcessUsage): ResourceNode[] {
    return this.nodes(this.childrenOf.get(process.pid) ?? [], String(process.pid));
  }

  /** Rows for `siblings`, grouped by name. `parentId` keeps the ids of groups unique. */
  nodes(siblings: readonly ProcessUsage[], parentId: string): ResourceNode[] {
    const byName = Map.groupBy(siblings, ({ name }) => name);
    return [...byName].flatMap(([name, named]) => {
      if (named.length >= MIN_GROUP_SIZE) {
        const members = named.map((process) => processNode(process, this.children(process)));
        return [groupNode(`group:${parentId}:${name}`, name, named, members)];
      }
      return named.map((process) => {
        const chain = this.chain(process);
        if (chain.length < MIN_GROUP_SIZE) return processNode(process, this.children(process));
        // The chain becomes a flat list. Other children stay below their parent.
        const members = chain.map((link, index) => {
          const others = (this.childrenOf.get(link.pid) ?? []).filter(
            (child) => child !== chain[index + 1],
          );
          return processNode(link, this.nodes(others, String(link.pid)));
        });
        return groupNode(`group:${processId(process)}`, name, [process], members);
      });
    });
  }

  /** `process` and its descendants of the same name, while each has only one such child. */
  private chain(process: ProcessUsage): ProcessUsage[] {
    const chain = [process];
    for (let next: ProcessUsage | undefined = process; next;) {
      const same: ProcessUsage[] = (this.childrenOf.get(next.pid) ?? []).filter(
        ({ name }) => name === process.name,
      );
      next = same.length === 1 ? same[0] : undefined;
      if (next) chain.push(next);
    }
    return chain;
  }
}

/** One row for `members`. Ending `tops` ends them all. */
function groupNode(
  id: string,
  name: string,
  tops: readonly ProcessUsage[],
  members: ResourceNode[],
): ResourceNode {
  const [first] = tops;
  const program = members[0]?.program;
  return {
    id,
    kind: "group",
    label: name,
    count: members.length,
    ...(program && members.every((member) => member.program === program) ? { program } : {}),
    ...(members.length > MAX_GROUP_ROWS ? { detail: `first ${MAX_GROUP_ROWS} listed` } : {}),
    own: sumUsage(members.map(({ own }) => own ?? NOTHING)),
    total: sumUsage(members.map(({ total }) => total)),
    children: members,
    size: sizeOf(members),
    ...(first && canEnd(first)
      ? { processes: tops.map(({ pid, started }) => ({ pid, started })) }
      : {}),
  };
}

// -- The tree --

/** The rows of each worktree. The key is null for Home. */
export type Places = Map<string | null, ResourceNode[]>;

export function placed(places: Places, path: string | null, node: ResourceNode): void {
  const nodes = places.get(path);
  if (nodes) nodes.push(node);
  else places.set(path, [node]);
}

/** Adds what Loxel runs for each worktree as one row, so that the user's own tabs stand out. */
export function placeInternals(places: Places, internals: Places): void {
  for (const [path, nodes] of internals) {
    const id = `internals:${path ?? ""}`;
    placed(places, path, container({ id, kind: "internals", label: "Loxel internals" }, nodes));
  }
}

export function buildResourceTree(
  usage: ResourceUsage,
  { names, tabs, pages, hidden }: ResourceTreeOptions,
): ResourceNode[] {
  const places: Places = new Map();
  const internals: Places = new Map();
  const tabOfTerminal = terminalTabs(tabs);

  const byTerminal = Map.groupBy(usage.processes, ({ owner }) =>
    owner.kind === "terminal" ? owner.terminalId : null,
  );
  for (const terminal of hidden.has("terminals") ? [] : usage.terminals) {
    const processes = byTerminal.get(terminal.id) ?? [];
    placed(places, terminal.worktreePath, terminalNode(terminal, processes, tabOfTerminal));
  }

  const browser = browserPageNodes(usage.processes, pages);
  const running = new Set(usage.terminals.map(({ id }) => id));
  const started = new Set([
    ...tabs.flatMap((tab) =>
      tab.terminalId !== undefined && running.has(tab.terminalId) ? [tabId(tab)] : [],
    ),
    ...browser.placed.flatMap(({ node }) => (node.tab ? [tabId(node.tab)] : [])),
  ]);
  const loaded = new Set(pages.flatMap((page) => pageTab(page) ?? []).map(tabId));

  const servers = languageServerNodes(usage.processes, names, tabs);
  const listed = hidden.has("languageServers") ? [] : servers;
  for (const node of listed) {
    const path = node.languageServer?.worktreePath;
    if (typeof path === "string") placed(internals, path, node);
  }

  for (const tab of tabs) {
    if (hidden.has(tab.group)) continue;
    const kind = PENDING_KINDS[tab.group];
    if (!kind) placed(places, tab.worktreePath, tabNode(tab, servers));
    else if (!started.has(tabId(tab))) {
      // A loaded page without a process crashed, or started after the sample.
      const isPending = !loaded.has(tabId(tab));
      placed(places, tab.worktreePath, pendingNode(tab, kind, isPending));
    }
  }

  const showsPages = !hidden.has("browserPages");
  for (const { worktreePath, node } of showsPages ? browser.placed : []) {
    placed(places, worktreePath, node);
  }

  // Loxel checks the Git status of all worktrees. Only those in use get a row for it.
  const loxelTools: ResourceNode[] = [];
  const isRunning = ({ kind, isPending }: ResourceNode) => kind !== "tab" && !isPending;
  const inUse = new Set([
    ...internals.keys(),
    ...[...places].flatMap(([path, nodes]) => (nodes.some(isRunning) ? [path] : [])),
  ]);
  for (const { worktreePath, node } of hidden.has("tools") ? [] : toolNodes(usage, inUse)) {
    if (worktreePath === null) loxelTools.push(node);
    else placed(internals, worktreePath, node);
  }
  placeInternals(places, internals);

  for (const path of hidden.has("emptyWorktrees") ? [] : names.worktrees) {
    if (!places.has(path)) places.set(path, []);
  }

  const shared = listed.filter(({ languageServer }) => languageServer?.worktreePath === null);
  const detached = detachedNode(usage.processes, names, tabOfTerminal);
  return withPlaces([
    ...projectNodes(places, names),
    ...(showsPages && browser.acrossWorktrees.length > 0
      ? [
          container(
            { id: "shared-pages", kind: "sharedPageProcesses", label: "Shared browser processes" },
            browser.acrossWorktrees,
          ),
        ]
      : []),
    ...(detached && !hidden.has("detached") ? [detached] : []),
    ...(hidden.has("loxel") ? [] : [loxelNode(browser.others, [...shared, ...loxelTools])]),
  ]);
}

/**
 * Gives each row its target, and marks the internal ones. Rows without a target of their own have
 * that of the row above.
 */
export function withPlaces(
  nodes: readonly ResourceNode[],
  above?: RevealTarget,
  isAboveInternal = false,
): ResourceNode[] {
  return nodes.map((node) => {
    const own: RevealTarget | undefined = node.tab ? { kind: "tab", tab: node.tab } : node.target;
    const target = own ?? above;
    const isInternal = isAboveInternal || node.kind === "internals" || node.kind === "loxel";
    return {
      ...node,
      ...(target ? { target } : {}),
      ...(isInternal ? { isInternal } : {}),
      children: withPlaces(node.children, target, isInternal),
    };
  });
}

/** The use of Loxel and everything it runs, hidden or not. */
export function totalUsage({ processes, tools }: ResourceUsage): Usage {
  return sumUsage([
    ...processes.map((process) => totalOf(process)),
    ...tools.map((tool) => endedUsage(tool)),
  ]);
}

function terminalTabs(tabs: readonly MonitorTab[]): Map<string, MonitorTab> {
  return new Map(
    tabs.flatMap((tab) => (tab.terminalId === undefined ? [] : [[tab.terminalId, tab] as const])),
  );
}

/** The row of a terminal. It stands for the shell too. */
function terminalNode(
  { id, isShown, isFrozen, lastActiveAt }: TerminalUsage,
  processes: readonly ProcessUsage[],
  tabOfTerminal: ReadonlyMap<string, MonitorTab>,
): ResourceNode {
  const forest = new ProcessForest(processes);
  const shell = forest.tops.find(({ parent }) => parent === null);
  // The parent of these exited while the processes were being listed.
  const orphans = forest.tops.filter((process) => process !== shell);
  const children = [
    ...(shell ? forest.children(shell) : []),
    ...forest.nodes(orphans, `terminal:${id}`),
  ];
  const tab = tabOfTerminal.get(id);
  return {
    id: `terminal:${id}`,
    kind: "terminal",
    label: tab?.title || "Terminal",
    ...(shell ? { detail: shell.name, pid: shell.pid, command: shell.command } : {}),
    own: shell ? ownUsage(shell) : NOTHING,
    total: shell ? totalOf(shell, children) : sumUsage(children.map(({ total }) => total)),
    children,
    size: sizeOf(children) + (shell ? 1 : 0),
    terminalId: id,
    isShown,
    isFrozen,
    lastActiveAt,
    ...(tab ? { tab } : {}),
  };
}

function languageServerNodes(
  processes: readonly ProcessUsage[],
  names: ResourceNames,
  tabs: readonly MonitorTab[],
): ResourceNode[] {
  const servers = processes.filter(({ owner }) => owner.kind === "languageServer");
  const forest = new ProcessForest(servers);
  return forest.tops.flatMap((process) => {
    const { owner } = process;
    if (owner.kind !== "languageServer") return [];
    const { name, worktreePath } = owner;
    const known = names.languageServer(name);
    const usedBy = tabs.filter(
      (tab) =>
        tab.language !== undefined &&
        known?.languageIds.includes(tab.language) &&
        (worktreePath === null || tab.worktreePath === worktreePath),
    );
    return [
      {
        ...processNode(process, forest.children(process)),
        kind: "languageServer" as const,
        label: known?.name ?? name,
        // The command line is a long path that does not help the user.
        detail: undefined,
        languageServer: { name, worktreePath },
        usedBy,
      },
    ];
  });
}

/** What the runs of a tool used that ended between two samples. */
const endedUsage = ({ cpuPercent }: ToolUsage): Usage => ({ ...NOTHING, cpu: cpuPercent });

/** What one row for a tool covers. */
interface ToolRow {
  name: string;
  worktreePath: string | null;
  usages: ToolUsage[];
  processes: ProcessUsage[];
  /** The worktrees without a row of their own that it stands for. */
  others: Set<string>;
}

/**
 * One row for each tool in each worktree of `listed`, and one for all other runs of the tool, with
 * no worktree. Like a group, a row covers its processes.
 */
function toolNodes(
  { processes, tools }: ResourceUsage,
  listed: ReadonlySet<string | null>,
): { worktreePath: string | null; node: ResourceNode }[] {
  const rows = new Map<string, ToolRow>();
  const rowOf = ({ name, worktreePath }: Pick<ToolUsage, "name" | "worktreePath">): ToolRow => {
    const place = listed.has(worktreePath) ? worktreePath : null;
    const key = JSON.stringify([name, place]);
    const row = rows.get(key) ?? {
      name,
      worktreePath: place,
      usages: [],
      processes: [],
      others: new Set(),
    };
    rows.set(key, row);
    if (worktreePath !== null && place === null) row.others.add(worktreePath);
    return row;
  };
  for (const tool of tools) rowOf(tool).usages.push(tool);
  for (const process of processes) {
    if (process.owner.kind === "tool") rowOf(process.owner).processes.push(process);
  }
  return [...rows].map(([key, row]) => {
    const forest = new ProcessForest(row.processes);
    const children = forest.tops.map((process) => processNode(process, forest.children(process)));
    const ended = sumUsage(row.usages.map(endedUsage));
    const node: ResourceNode = {
      id: `tool:${key}`,
      kind: "tool",
      label: row.name,
      ...toolTexts(row),
      own: add(ended, sumUsage(children.map(({ own }) => own ?? NOTHING))),
      total: add(ended, sumUsage(children.map(({ total }) => total))),
      children,
      size: sizeOf(children),
    };
    return { worktreePath: row.worktreePath, node };
  });
}

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

function toolTexts({ usages, others }: ToolRow): Pick<ResourceNode, "detail" | "hint"> {
  const runs = usages.reduce((sum, tool) => sum + tool.runs, 0);
  const byCommand = new Map<string, number>();
  for (const command of usages.flatMap(({ commands }) => commands)) {
    byCommand.set(command.name, (byCommand.get(command.name) ?? 0) + command.runs);
  }
  const worktrees = others.size > 0 ? counted(others.size, "worktree") : null;
  const detail = [runs > 0 && `${counted(runs, "run")} in the last minute`, worktrees]
    .filter(Boolean)
    .join(" · ");
  const hint = [
    worktrees && `Includes ${worktrees} with nothing else running`,
    ...[...byCommand].toSorted(([, a], [, b]) => b - a).map(([name, count]) => `${name}: ${count}`),
  ]
    .filter(Boolean)
    .join("\n");
  return { ...(detail ? { detail } : {}), ...(hint ? { hint } : {}) };
}

const tabId = ({ windowId, worktreePath, id }: MonitorTab) =>
  `tab:${windowId}:${worktreePath ?? ""}:${id}`;

/** The tabs that have a process of their own once they start. */
const PENDING_KINDS: Partial<Record<ResourceGroup, ResourceNodeKind>> = {
  terminals: "terminal",
  browserPages: "browserPage",
};

/** The row of a terminal or page that is not running, mostly since its worktree was not shown yet. */
function pendingNode(tab: MonitorTab, kind: ResourceNodeKind, isPending: boolean): ResourceNode {
  return {
    id: tabId(tab),
    kind,
    label: tab.title,
    own: null,
    total: NOTHING,
    children: [],
    size: 0,
    isPending,
    tab,
  };
}

function tabNode(tab: MonitorTab, servers: readonly ResourceNode[]): ResourceNode {
  const uses = servers.flatMap(({ id, label, languageServer, usedBy }) =>
    languageServer && usedBy?.includes(tab)
      ? [{ id, label, languageServer: languageServer.name }]
      : [],
  );
  return {
    id: tabId(tab),
    kind: "tab",
    label: tab.title,
    own: null,
    total: NOTHING,
    children: [],
    size: 0,
    tab,
    uses,
  };
}

interface BrowserPageNodes {
  placed: { worktreePath: string | null; node: ResourceNode }[];
  /** The rows of processes shared by pages of several worktrees. */
  acrossWorktrees: ResourceNode[];
  /** The processes that no page runs in. */
  others: ProcessUsage[];
}

/**
 * The rows of browser pages. The server counts their processes for the app, since only the app knows
 * which page each belongs to. A process that several pages share gets a row of its own, linked to
 * them: how much of it each page uses is not known.
 */
function browserPageNodes(
  processes: readonly ProcessUsage[],
  pages: readonly BrowserPageProcesses[],
): BrowserPageNodes {
  const ofApp = new Map(
    processes.flatMap((process) =>
      process.owner.kind === "loxel" && process.owner.part === "app"
        ? [[process.pid, process] as const]
        : [],
    ),
  );
  const pagesIn = new Map<number, BrowserPageProcesses[]>();
  for (const page of pages) {
    for (const pid of page.pids) {
      if (!ofApp.has(pid)) continue;
      const sharing = pagesIn.get(pid);
      if (sharing) sharing.push(page);
      else pagesIn.set(pid, [page]);
    }
  }

  const placed: BrowserPageNodes["placed"] = [];
  const acrossWorktrees: ResourceNode[] = [];
  const sharedOf = new Map<number, ResourceNode>();
  for (const [pid, sharing] of pagesIn) {
    const process = ofApp.get(pid);
    const [first] = sharing;
    if (!process || !first || sharing.length === 1) continue;
    const node: ResourceNode = {
      ...processNode(process, []),
      kind: "sharedPageProcess",
      label: `Shared by ${sharing.length} pages`,
      detail: undefined,
      usedBy: sharing.flatMap((page) => pageTab(page) ?? []),
    };
    sharedOf.set(pid, node);
    const { worktreePath } = first;
    if (sharing.every((page) => page.worktreePath === worktreePath)) {
      placed.push({ worktreePath, node });
    } else {
      acrossWorktrees.push(node);
    }
  }

  for (const page of pages) {
    const known = page.pids.filter((pid) => pagesIn.has(pid));
    // Its processes started after the sample, or it crashed.
    if (known.length === 0) continue;
    const alone = known.flatMap((pid) => (sharedOf.has(pid) ? [] : (ofApp.get(pid) ?? [])));
    const main = alone.find(({ pid }) => pid === page.pids[0]);
    const children = alone
      .filter((process) => process !== main)
      .map((process): ResourceNode => ({
        ...processNode(process, []),
        label: "Embedded page",
        detail: undefined,
      }));
    const own = main ? ownUsage(main) : null;
    const tab = pageTab(page);
    const node: ResourceNode = {
      id: `page:${page.webContentsId}`,
      kind: "browserPage",
      label: tab?.title ?? "Incognito",
      own,
      total: sumUsage([...(own ? [own] : []), ...children.map(({ total }) => total)]),
      children,
      size: alone.length,
      ...(main ? { pid: main.pid } : {}),
      isFrozen: page.isFrozen,
      ...(tab ? { tab } : {}),
      uses: known.flatMap((pid) => {
        const shared = sharedOf.get(pid);
        return shared ? [{ id: shared.id, label: shared.label }] : [];
      }),
    };
    placed.push({ worktreePath: page.worktreePath, node });
  }
  return { placed, acrossWorktrees, others: processes.filter(({ pid }) => !pagesIn.has(pid)) };
}

function pageTab({ tab, worktreePath }: BrowserPageProcesses): MonitorTab | null {
  return tab && { ...tab, worktreePath, group: "browserPages" };
}

export function folderName(path: string): string {
  return path.split("/").findLast(Boolean) ?? path;
}

export function projectNodes(places: Places, names: ResourceNames): ResourceNode[] {
  const projects = new Map<
    string,
    { label: string; avatar: Avatar | undefined; worktrees: ResourceNode[] }
  >();
  const home: ResourceNode[] = [];
  for (const [path, children] of places) {
    if (path === null) {
      home.push(
        container(
          { id: "home", kind: "project", label: "Home", target: { kind: "worktree", path: null } },
          children,
        ),
      );
      continue;
    }
    const known = names.worktree(path);
    const projectId = known?.projectId ?? "";
    const project = projects.get(projectId) ?? {
      label: known?.project ?? "Other folders",
      avatar: known?.projectAvatar,
      worktrees: [],
    };
    projects.set(projectId, project);
    const label = known?.label ?? folderName(path);
    project.worktrees.push(
      container(
        {
          id: `worktree:${path}`,
          kind: "worktree",
          label,
          ...(known ? { avatar: known.avatar, target: { kind: "worktree", path } } : {}),
        },
        children,
      ),
    );
  }
  return [
    ...[...projects].map(([id, { label, avatar, worktrees }]) =>
      container(
        { id: `project:${id}`, kind: "project", label, ...(avatar ? { avatar } : {}) },
        worktrees,
      ),
    ),
    ...home,
  ];
}

/** The row for processes that left their terminal. Null if there are none. */
function detachedNode(
  processes: readonly ProcessUsage[],
  names: ResourceNames,
  tabOfTerminal: ReadonlyMap<string, MonitorTab>,
): ResourceNode | null {
  const forest = new ProcessForest(processes.filter(({ owner }) => owner.kind === "detached"));
  if (forest.tops.length === 0) return null;
  const children = forest.tops.map((process): ResourceNode => {
    const node = processNode(process, forest.children(process));
    if (process.owner.kind !== "detached") return node;
    const { terminalId, worktreePath } = process.owner;
    const tab = terminalId === null ? undefined : tabOfTerminal.get(terminalId);
    const known = worktreePath === null ? null : names.worktree(worktreePath);
    const worktree = worktreePath && (known?.label ?? folderName(worktreePath));
    return {
      ...node,
      detail: [worktree && `from ${worktree}`, node.detail].filter(Boolean).join(" · "),
      ...(tab ? { tab } : {}),
      ...(known ? { target: { kind: "worktree", path: worktreePath } } : {}),
    };
  });
  return container({ id: "detached", kind: "detached", label: "Detached" }, children);
}

export const LOXEL_PARTS = [
  ["app", "App"],
  ["server", "Server"],
  ["terminalHost", "Terminal hosts"],
] as const;

function loxelNode(
  processes: readonly ProcessUsage[],
  /** The language servers and tools that work for no single worktree. */
  shared: readonly ResourceNode[],
): ResourceNode {
  const parts = LOXEL_PARTS.flatMap(([part, label]): ResourceNode[] => {
    const forest = new ProcessForest(
      processes.filter(({ owner }) => owner.kind === "loxel" && owner.part === part),
    );
    const [only, ...others] = forest.tops;
    if (!only) return [];
    if (others.length === 0) {
      return [
        {
          ...processNode(only, forest.children(only)),
          id: `loxel:${part}`,
          label,
          detail: undefined,
        },
      ];
    }
    const members = forest.tops.map((top) => processNode(top, forest.children(top)));
    return [{ ...groupNode(`loxel:${part}`, label, forest.tops, members), label }];
  });
  return container({ id: "loxel", kind: "loxel", label: "Loxel itself" }, [...parts, ...shared]);
}

// -- The flat list --

/** A row of the flat list. */
export interface ProcessRow {
  node: ResourceNode;
  /** The avatar of the worktree the process is in. */
  avatar?: Avatar;
  /** The worktree and tab the process is in. */
  place: string;
}

/** Every process in `tree` as a flat list. A group is one row. */
export function flattenProcesses(tree: readonly ResourceNode[]): ProcessRow[] {
  const rows: ProcessRow[] = [];
  const visit = (node: ResourceNode, place: readonly string[], above: Avatar | undefined) => {
    const avatar = node.kind === "worktree" ? node.avatar : above;
    if (node.own) {
      rows.push({ node, place: place.join(" › "), ...(avatar ? { avatar } : {}) });
    }
    // The group's row covers its members, so only their children are listed.
    const isGroup = node.kind === "group" || node.kind === "tool";
    const below = isGroup ? node.children.flatMap((m) => m.children) : node.children;
    const isPlace = !isGroup && !["process", "project", "internals"].includes(node.kind);
    const inside = isPlace ? [...place, node.label] : place;
    for (const child of below) visit(child, inside, avatar);
  };
  for (const node of tree) visit(node, [], undefined);
  return rows;
}

// -- Filter --

/** Whether the row itself contains `query`, which must be in lower case. */
export function matchesQuery({ label, detail = "" }: ResourceNode, query: string): boolean {
  return label.toLowerCase().includes(query) || detail.toLowerCase().includes(query);
}

/** The rows that match `query`, with everything above and below them. Their numbers do not change. */
export function filterTree(nodes: readonly ResourceNode[], query: string): ResourceNode[] {
  return nodes.flatMap((node) => {
    if (matchesQuery(node, query)) return [node];
    const children = filterTree(node.children, query);
    return children.length > 0 ? [{ ...node, children }] : [];
  });
}

// -- Order --

export type SortColumn = Resource | "lastActive" | "name";
export interface Sort {
  column: SortColumn;
  /** Sorts a resource by what each row uses itself, instead of its total. */
  own?: boolean;
  /** Sorts a resource by its peak, in the history. */
  peak?: boolean;
  descending: boolean;
}

/** The value to sort by. Null sorts last. */
function sortValue(node: ResourceNode, { column, own, peak }: Sort): number | string | null {
  if (column === "lastActive") return node.lastActiveAt ?? null;
  if (column === "name") return node.label;
  const usage = peak ? node.peak : own ? node.own : node.total;
  return usage ? amountOf(usage, column) : null;
}

/** These rows come last in every order. */
const LAST_KINDS: readonly ResourceNodeKind[] = [
  "internals",
  "sharedPageProcesses",
  "detached",
  "loxel",
];

export function compareNodes(a: ResourceNode, b: ResourceNode, sort: Sort): number {
  const rank = LAST_KINDS.indexOf(a.kind) - LAST_KINDS.indexOf(b.kind);
  if (rank !== 0) return rank;
  // Projects and worktrees have no use of their own, so they are sorted by their total.
  const by = a.own === null && b.own === null ? { ...sort, own: false } : sort;
  const [x, y] = [sortValue(a, by), sortValue(b, by)];
  if (x === null || y === null) return Number(x === null) - Number(y === null);
  const order =
    typeof x === "string" && typeof y === "string" ? x.localeCompare(y) : Number(x) - Number(y);
  return (
    (sort.descending ? -order : order) ||
    b.total.memory - a.total.memory ||
    a.label.localeCompare(b.label)
  );
}
