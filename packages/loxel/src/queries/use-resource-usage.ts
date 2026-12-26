/** Data for the Resource Monitor. The hooks poll while they are mounted. */
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import type { ResourceUsageAnswer } from "@/api/resource-usage-model";
import type { WindowTab } from "@/api/tabs-model";
import { worktreeRef } from "@/api/worktree-ref";
import type { BrowserPageProcesses } from "@/electron/browser-page-protocol";
import { frontendLog } from "@/lib/frontend-logger";
import { resolveLanguage } from "@/lib/resolve-language";
import type { MonitorTab, ResourceGroup } from "@/lib/resource-tree";
import { WINDOW_ID } from "@/lib/window-id";
import { windowTabsWithFavicons } from "@/lib/window-tabs";
import { useSettingsStore } from "@/store/settings-store";

import { queryKeys } from "./query-keys";

/** What the processes use, and the browser pages among them. */
export interface MonitorUsage extends ResourceUsageAnswer {
  pages: BrowserPageProcesses[];
}

const log = frontendLog.child("ui");

const REFRESH_MS = 2500;
/** Rates such as CPU use need two samples, so the second one is taken sooner. */
const FIRST_REFRESH_MS = 1000;
const TABS_REFRESH_MS = 20_000;
/** The start of a terminal panel's id. See `terminalPanelId`. */
const TERMINAL_PANEL_PREFIX = "terminal-";

/** Every window's browser pages. There are none in a normal browser. */
async function browserPages(): Promise<BrowserPageProcesses[]> {
  try {
    return (await window.electronAPI?.getBrowserPageProcesses()) ?? [];
  } catch (err) {
    // Their processes are then listed under Loxel itself.
    log.debug("Could not list the browser pages", { error: err });
    return [];
  }
}

/** What the processes use, from the window's own server, with the app's browser pages. */
export function useResourceUsage() {
  const server = localServerId();
  return useQuery({
    queryKey: queryKeys.resourceUsage(server),
    queryFn: async (): Promise<MonitorUsage> => {
      // Asked together, so that a page and its processes are of the same moment.
      const [usage, pages] = await Promise.all([api.getResourceUsage(server), browserPages()]);
      return { ...usage, pages };
    },
    refetchInterval: ({ state }) =>
      state.data?.machine.cpuPercent === null ? FIRST_REFRESH_MS : REFRESH_MS,
    // Do not show old numbers when the monitor is opened again.
    gcTime: 0,
    staleTime: 0,
  });
}

/** The group of each type of tab. The other types, such as files and drawings, are editors. */
const TAB_GROUPS: Record<string, ResourceGroup> = {
  terminal: "terminals",
  diff: "diffs",
  browser: "browserPages",
};

interface Place {
  worktreePath: string | null;
  windowId: string;
}

const placeKey = ({ worktreePath, windowId }: Place) => JSON.stringify([worktreePath, windowId]);

/**
 * Where to look for tabs: Home and every worktree, in every window. A tab is only set up once its
 * worktree is shown, so what is running does not tell where there are tabs.
 */
function placesOf(usage: ResourceUsageAnswer, worktrees: readonly string[]): Place[] {
  const paths = new Set([
    ...worktrees,
    // Folders outside the known worktrees.
    ...usage.terminals.flatMap(({ worktreePath }) => worktreePath ?? []),
  ]);
  const others = usage.windows.filter((id) => id !== WINDOW_ID);
  return [
    // Another window cannot be asked for its Home tabs.
    { worktreePath: null, windowId: WINDOW_ID },
    ...[WINDOW_ID, ...others].flatMap((windowId) =>
      [...paths].map((worktreePath) => ({ worktreePath, windowId })),
    ),
  ];
}

type ListedTab = Pick<WindowTab, "id" | "title" | "type" | "filePath" | "terminalId" | "url"> & {
  faviconUrl?: string;
};

/** The tabs at a place. Another window answers if that one is closed. */
async function tabsAt({ worktreePath, windowId }: Place) {
  if (windowId === WINDOW_ID) {
    const ref = worktreePath === null ? null : worktreeRef(localServerId(), worktreePath);
    const tabs: ListedTab[] = await windowTabsWithFavicons(ref);
    return { windowId, tabs };
  }
  const { tabs, ...answer } = await api.getWorktreeTabs(
    worktreeRef(localServerId(), worktreePath ?? ""),
    windowId,
  );
  return {
    windowId: answer.windowId,
    tabs: tabs.map((tab): ListedTab => {
      const isTerminal = tab.type === "terminal" && tab.id.startsWith(TERMINAL_PANEL_PREFIX);
      return isTerminal ? { ...tab, terminalId: tab.id.slice(TERMINAL_PANEL_PREFIX.length) } : tab;
    }),
  };
}

async function listTabs(places: readonly Place[]): Promise<MonitorTab[]> {
  const { fileAssociations } = useSettingsStore.getState();
  const found = new Map<string, MonitorTab>();
  const answers = await Promise.all(
    places.map(async (place) => {
      try {
        return { place, ...(await tabsAt(place)) };
      } catch (err) {
        // The rows are still shown, without tab names.
        log.debug("Could not list a worktree's tabs", { error: err });
        return { place, windowId: place.windowId, tabs: [] };
      }
    }),
  );
  for (const { place, windowId, tabs } of answers) {
    for (const { id, title, type, filePath, terminalId, url, faviconUrl } of tabs) {
      // A normal browser has no browser panels.
      if (type === "browser" && !window.electronAPI) continue;
      const key = JSON.stringify([place.worktreePath, windowId, id]);
      if (found.has(key)) continue;
      const language =
        type === "code-editor" && filePath ? resolveLanguage(filePath, fileAssociations) : null;
      found.set(key, {
        worktreePath: place.worktreePath,
        windowId,
        id,
        title,
        group: TAB_GROUPS[type] ?? "editors",
        ...(terminalId === undefined ? {} : { terminalId }),
        ...(language === null ? {} : { language }),
        ...(url === undefined ? {} : { url }),
        ...(faviconUrl === undefined ? {} : { faviconUrl }),
      });
    }
  }
  return [...found.values()];
}

/** The tabs of Home and of every worktree, set up or not. `worktrees` are the known ones' paths. */
export function useMonitorTabs(
  usage: ResourceUsageAnswer | undefined,
  worktrees: readonly string[],
): MonitorTab[] {
  const places = useMemo(() => (usage ? placesOf(usage, worktrees) : []), [usage, worktrees]);
  const terminals = usage?.terminals.map(({ id }) => id) ?? [];
  const { data } = useQuery({
    queryKey: queryKeys.resourceTabs(localServerId(), [
      ...places.map(placeKey).toSorted(),
      ...terminals.toSorted(),
    ]),
    queryFn: () => listTabs(places),
    enabled: places.length > 0,
    placeholderData: (previous) => previous,
    gcTime: 0,
    // Picks up renamed tabs, and windows that did not answer.
    refetchInterval: TABS_REFRESH_MS,
    staleTime: TABS_REFRESH_MS,
  });
  return data ?? NO_TABS;
}

const NO_TABS: MonitorTab[] = [];
