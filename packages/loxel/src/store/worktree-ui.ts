/**
 * Per-worktree UI state (selections, search, panel layout).
 * Each worktree gets its own store instance via the worktree store factory.
 */
import type { PanelOpenOptions } from "@/api/panel-placement-model";
import type { OpenTerminalPanel } from "@/api/ws-protocol";
import type { FileLocation } from "@/lib/open-file";

import type { BrowserControlIntent } from "./browser-control";
import { createWorktreeStore } from "./worktree-store";

export type PanelSide = "left" | "right";
export type BranchFilterPreset =
  | "all"
  | "current-and-main"
  | "recent-1d"
  | "recent-2d"
  | "recent-3d"
  | "recent-5d";

export type DateRangePreset = "all" | "today" | "7d" | "30d" | "custom";

export interface SearchFilters {
  branches: string[];
  users: string[];
  dateRange: DateRangePreset;
  customDateFrom: string | null;
  customDateTo: string | null;
  paths: string;
}

const DEFAULT_SEARCH_FILTERS: SearchFilters = {
  branches: [],
  users: [],
  dateRange: "all",
  customDateFrom: null,
  customDateTo: null,
  paths: "",
};

/** A project files panel reveal request; `expand` also expands the revealed folder. */
export interface PendingReveal {
  path: string;
  expand: boolean;
}

/**
 * What waits for a worktree's editor area to mount: a file, a page or a terminal to open, or an open
 * tab to show.
 */
export type PendingOpen = (
  | ({ kind: "file"; path: string; location?: FileLocation } & PanelOpenOptions)
  | ({
      kind: "url";
      url: string;
      incognito?: true;
      /**
       * Browser control waits on the tab (`loxel --browser-use`): its panel gets id `panelId`, chosen
       * ahead so its page loads at once, before the panel exists when the open is queued.
       */
      control?: { panelId: string; intent: BrowserControlIntent };
      /** The id its panel will get, chosen when the open is queued. */
      panelId?: string;
    } & PanelOpenOptions)
  | { kind: "terminal"; terminal: OpenTerminalPanel }
  /** `fromHere`: the link to it was followed in this layout (see `showTab`). */
  | { kind: "tab"; tabId: string; fromHere: boolean }
) & {
  /** The server's open inbox request this opens, which the server keeps until it is placed. */
  inboxId?: string;
};

interface WorktreeUIState {
  // Branches panel collapse & side (used by GraphPanel's inner dockview)
  branchesPanelCollapsed: boolean;
  toggleBranchesPanel: () => void;
  branchesPanelSide: PanelSide;
  setBranchesPanelSide: (side: PanelSide) => void;

  // Commit search
  searchQuery: string;
  setSearchQuery: (query: string) => void;

  // Search filters
  searchFilters: SearchFilters;
  setSearchFilters: (filters: Partial<SearchFilters>) => void;
  resetSearchFilters: () => void;

  // Branch filtering
  branchFilterPreset: BranchFilterPreset;
  setBranchFilterPreset: (preset: BranchFilterPreset) => void;

  // Selected diff file (shared between file tree and diff view)
  selectedDiffFile: string | null;
  /** Select a diff file; selecting any other file than `editedDiffFile` releases it. */
  setSelectedDiffFile: (file: string | null) => void;
  /**
   * A file edited in the diff viewer, which stays selected and shown even after it leaves the
   * diff (an edit can make it match its base), so the viewer does not jump to another file.
   */
  editedDiffFile: string | null;
  setEditedDiffFile: (file: string | null) => void;

  // Graph column layout
  graphColumnSizing: Record<string, number>;
  setGraphColumnSizing: (sizing: Record<string, number>) => void;
  graphColumnOrder: string[];
  setGraphColumnOrder: (order: string[]) => void;

  // Project files panel
  selectedProjectFile: string | null;
  setSelectedProjectFile: (file: string | null) => void;
  expandedProjectFolders: Set<string>;
  toggleProjectFolder: (folder: string) => void;
  setExpandedProjectFolders: (folders: Set<string>) => void;
  /** Update selected file when a path is renamed or moved. */
  renameProjectPaths: (oldPrefix: string, newPrefix: string) => void;
  /**
   * A path the project files panel should reveal (and, for `expand`, expand) as soon as its tree
   * can show it and the panel is mounted — set across a worktree switch, before a newly opened
   * Others folder is listed, or while the panel is being shown.
   */
  pendingReveal: PendingReveal | null;
  setPendingReveal: (reveal: PendingReveal | null) => void;
  /**
   * Panels to open once this worktree's editor area is mounted — queued across a worktree switch,
   * or while the window is still launching. Taken by the center layout when it mounts.
   */
  pendingOpens: PendingOpen[];
  queueOpen: (open: PendingOpen) => void;
  takePendingOpens: () => PendingOpen[];
  /** Forget a queued open, if it is still waiting. */
  dropPendingOpen: (open: PendingOpen) => void;
}

export const {
  useStore: useWorktreeUI,
  getStore: getWorktreeUI,
  getCurrent: getCurrentWorktreeUI,
  purge: purgeUIWorktree,
} = createWorktreeStore<WorktreeUIState>((set, get) => ({
  branchesPanelCollapsed: false,
  toggleBranchesPanel: () => set((s) => ({ branchesPanelCollapsed: !s.branchesPanelCollapsed })),
  branchesPanelSide: "left",
  setBranchesPanelSide: (side) => set({ branchesPanelSide: side }),

  searchQuery: "",
  setSearchQuery: (query) => set({ searchQuery: query }),

  searchFilters: DEFAULT_SEARCH_FILTERS,
  setSearchFilters: (filters) =>
    set((s) => ({ searchFilters: { ...s.searchFilters, ...filters } })),
  resetSearchFilters: () => set({ searchFilters: DEFAULT_SEARCH_FILTERS }),

  branchFilterPreset: "all",
  setBranchFilterPreset: (preset) => set({ branchFilterPreset: preset }),

  selectedDiffFile: null,
  setSelectedDiffFile: (file) =>
    set((s) => ({
      selectedDiffFile: file,
      editedDiffFile: file === s.editedDiffFile ? s.editedDiffFile : null,
    })),
  editedDiffFile: null,
  setEditedDiffFile: (file) => set({ editedDiffFile: file }),

  graphColumnSizing: {},
  setGraphColumnSizing: (sizing) => set({ graphColumnSizing: sizing }),
  graphColumnOrder: [],
  setGraphColumnOrder: (order) => set({ graphColumnOrder: order }),

  selectedProjectFile: null,
  setSelectedProjectFile: (file) => set({ selectedProjectFile: file }),
  expandedProjectFolders: new Set(),
  toggleProjectFolder: (folder) =>
    set((s) => {
      const next = new Set(s.expandedProjectFolders);
      if (next.has(folder)) next.delete(folder);
      else next.add(folder);
      return { expandedProjectFolders: next };
    }),
  setExpandedProjectFolders: (folders) => set({ expandedProjectFolders: new Set(folders) }),
  pendingReveal: null,
  setPendingReveal: (reveal) => set({ pendingReveal: reveal }),
  pendingOpens: [],
  queueOpen: (open) => set((s) => ({ pendingOpens: [...s.pendingOpens, open] })),
  takePendingOpens: () => {
    const opens = get().pendingOpens;
    if (opens.length > 0) set({ pendingOpens: [] });
    return opens;
  },
  dropPendingOpen: (open) =>
    set((s) =>
      s.pendingOpens.includes(open)
        ? { pendingOpens: s.pendingOpens.filter((other) => other !== open) }
        : s,
    ),
  renameProjectPaths: (oldPrefix, newPrefix) =>
    set((s) => {
      let sel = s.selectedProjectFile;
      if (sel === oldPrefix) {
        sel = newPrefix;
      } else if (sel?.startsWith(oldPrefix + "/")) {
        sel = newPrefix + sel.slice(oldPrefix.length);
      }
      const expandedProjectFolders = remapPaths(s.expandedProjectFolders, oldPrefix, newPrefix);
      return {
        ...(sel !== s.selectedProjectFile ? { selectedProjectFile: sel } : {}),
        ...(expandedProjectFolders !== s.expandedProjectFolders ? { expandedProjectFolders } : {}),
      };
    }),
}));

function remapPaths(paths: Set<string>, oldPrefix: string, newPrefix: string): Set<string> {
  let changed = false;
  const next = new Set<string>();
  for (const p of paths) {
    if (p === oldPrefix) {
      next.add(newPrefix);
      changed = true;
    } else if (p.startsWith(oldPrefix + "/")) {
      next.add(newPrefix + p.slice(oldPrefix.length));
      changed = true;
    } else {
      next.add(p);
    }
  }
  return changed ? next : paths;
}
