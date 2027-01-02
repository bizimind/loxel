/** Data for the Resource Monitor. The hooks poll while they are mounted. */
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import type { ResourceUsageAnswer } from "@/api/resource-usage-model";
import type { ListedTab } from "@/api/window-tabs-model";
import type { BrowserPageProcesses } from "@/electron/browser-page-protocol";
import { frontendLog } from "@/lib/frontend-logger";
import { resolveLanguage } from "@/lib/resolve-language";
import type { MonitorTab, ResourceGroup } from "@/lib/resource-tree";
import { WINDOW_ID } from "@/lib/window-id";
import { allWindowTabs } from "@/lib/window-tabs";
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

/**
 * Lists the tabs of `windows` in Home and in every worktree. A tab is only set up once its worktree
 * is shown, so what is running does not tell where there are tabs.
 */
async function listTabs(
  windows: readonly string[],
  worktrees: readonly string[],
): Promise<MonitorTab[]> {
  const server = localServerId();
  const { fileAssociations } = useSettingsStore.getState();
  const toMonitorTab = (tab: ListedTab, windowId: string): MonitorTab => {
    const { id, title, type, worktreePath, filePath, terminalId, url, faviconUrl } = tab;
    const language =
      type === "code-editor" && filePath ? resolveLanguage(filePath, fileAssociations) : null;
    return {
      ...{ worktreePath, windowId, id, title, group: TAB_GROUPS[type] ?? "editors" },
      ...(terminalId === undefined ? {} : { terminalId }),
      ...(language === null ? {} : { language }),
      ...(url === undefined ? {} : { url }),
      ...(faviconUrl === undefined ? {} : { faviconUrl }),
    };
  };
  const answers = await Promise.all(
    windows.map(async (windowId) => {
      try {
        const tabs = await (windowId === WINDOW_ID
          ? allWindowTabs(server, worktrees)
          : api.listWindowTabs(server, windowId, worktrees));
        return tabs.map((tab) => toMonitorTab(tab, windowId));
      } catch (err) {
        // What runs is still listed, without the names of its tabs.
        log.debug("Could not list a window's tabs", { error: err });
        return [];
      }
    }),
  );
  // A normal browser has no browser panels.
  return answers.flat().filter(({ group }) => group !== "browserPages" || window.electronAPI);
}

/** The tabs of Home and of every worktree, set up or not. `worktrees` are the known ones' paths. */
export function useMonitorTabs(
  usage: ResourceUsageAnswer | undefined,
  worktrees: readonly string[],
): MonitorTab[] {
  const paths = useMemo(
    () =>
      new Set([
        ...worktrees,
        // Folders outside the known worktrees.
        ...(usage?.terminals ?? []).flatMap(({ worktreePath }) => worktreePath ?? []),
        ...(usage?.processes ?? []).flatMap(({ owner }) =>
          owner.kind === "languageServer" ? (owner.worktreePath ?? []) : [],
        ),
      ])
        .values()
        .toArray()
        .toSorted(),
    [usage, worktrees],
  );
  const windows = [...new Set([WINDOW_ID, ...(usage?.windows ?? [])])].toSorted();
  const terminals = usage?.terminals.map(({ id }) => id) ?? [];
  const { data } = useQuery({
    queryKey: queryKeys.resourceTabs(localServerId(), [
      ...windows,
      ...paths,
      ...terminals.toSorted(),
    ]),
    queryFn: () => listTabs(windows, paths),
    enabled: usage !== undefined,
    placeholderData: (previous) => previous,
    gcTime: 0,
    // Picks up renamed tabs, and windows that did not answer.
    refetchInterval: TABS_REFRESH_MS,
    staleTime: TABS_REFRESH_MS,
  });
  return data ?? NO_TABS;
}

const NO_TABS: MonitorTab[] = [];
