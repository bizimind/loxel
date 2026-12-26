/**
 * What main and the windows tell each other about browser pages: their cost
 * (`browser-page-lifecycle.ts`) and their processes (`browser-page-processes.ts`).
 */
import { z } from "zod";

import { isStorableFavicon } from "../url-utils";

/** One page's share of its renderer process. */
export interface BrowserPageUsage {
  webContentsId: number;
  /** Resident memory, in KB. Pages sharing a process split it evenly. */
  memoryKB: number;
  /** CPU use, in percent of one core, since the previous measurement (0 on the first). */
  cpuPercent: number;
  /** It plays sound or has DevTools open, so it must keep running. */
  inUse: boolean;
  /** A terminal controls it (browser control): never frozen, and not unloaded for memory. */
  controlled: boolean;
}

export interface BrowserPagesUsage {
  /** The machine's physical memory, in KB. */
  totalMemoryKB: number;
  pages: BrowserPageUsage[];
}

/** Where a page's tab is, as its window tells main. */
export const BrowserPagePlaceSchema = z.object({
  /** Null for a tab in Home. */
  worktreePath: z.string().nullable(),
  windowId: z.string(),
  /** The tab's id in that window's layout. */
  panelId: z.string(),
  /** The favicon its tab shows. Never set for an incognito page. */
  faviconUrl: z.string().refine(isStorableFavicon).optional(),
});
export type BrowserPagePlace = z.infer<typeof BrowserPagePlaceSchema>;

/** A loaded page of any window, and the processes it runs in. */
export interface BrowserPageProcesses {
  webContentsId: number;
  worktreePath: string | null;
  /** The page's own process first, then those of frames from other sites. Pages can share them. */
  pids: number[];
  /** Whether Loxel froze it in the background. */
  isFrozen: boolean;
  /** Null for an incognito page. */
  tab: { windowId: string; id: string; title: string; url: string; faviconUrl?: string } | null;
}
