import type { DockviewApi } from "dockview-react";

/**
 * The version of the outer dockview layouts that held the tool zones before ZoneLayout: the rows
 * stored with it are read once to carry a worktree's zones over (zone-migration.ts).
 */
export const LAYOUT_VERSION = 29;

/**
 * Gap-filling panel title: scans existing panel titles and returns the first
 * unused number. E.g. if "Terminal" and "Terminal 3" exist, returns "Terminal 2".
 *
 * Naming convention: number 1 → bare prefix ("Terminal"), 2+ → "Terminal 2", etc.
 * Automatically worktree-scoped because api.panels only contains the active layout.
 */
export function nextPanelTitle(api: DockviewApi, prefix: string): string {
  const used = new Set<number>();
  for (const p of api.panels) {
    const t = p.title ?? "";
    if (t === prefix) {
      used.add(1);
    } else if (t.startsWith(prefix + " ")) {
      const n = parseInt(t.slice(prefix.length + 1), 10);
      if (Number.isFinite(n)) used.add(n);
    }
  }
  let n = 1;
  while (used.has(n)) n++;
  return n === 1 ? prefix : `${prefix} ${n}`;
}
