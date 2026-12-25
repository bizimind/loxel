/**
 * Added 2026-12-25.
 *
 * Converts: center layouts saved with the numeric ids dockview gives groups (`1`, `2`), to Loxel's
 * (`g` and 4 hex digits, see components/dockview/group-ids.ts).
 *
 * Why: `loxel tabs` names groups by id, and dockview's counter gives a closed group's number to a
 * later one.
 */
import { hashStringToBigInt } from "@/lib/hash-color";

import { type CenterLayout, convertCenterLayouts, type GridNode } from "./center-layout-rows";
import type { Migration } from "./migration";

const GROUP_ID = /^g[0-9a-f]{4}$/;

export const centerGroupIds: Migration = {
  name: "numeric group ids in center layouts",
  database: "stores.db",
  migrate: (db) => convertCenterLayouts(db, replaceNumericIds),
};

type Group = Exclude<GridNode["data"], GridNode[]>;

function gridGroups({ data }: GridNode): Group[] {
  return Array.isArray(data) ? data.flatMap(gridGroups) : [data];
}

function layoutGroups({ grid, floatingGroups = [], popoutGroups = [] }: CenterLayout): Group[] {
  const detached = [...floatingGroups, ...popoutGroups].flatMap((window) => [
    ...(window.data ? [window.data] : []),
    ...(window.grid ? gridGroups(window.grid.root) : []),
  ]);
  return [...gridGroups(grid.root), ...detached];
}

function toGroupId(value: number): string {
  return `g${(value & 0xffff).toString(16).padStart(4, "0")}`;
}

/**
 * The new ids come from the old ones and the layout's storage key rather than chance: earlier
 * versions derived them this way on each read without saving them, so scripts may know them.
 */
function replaceNumericIds(layout: CenterLayout, storageKey: string): boolean {
  const groups = layoutGroups(layout);
  const used = new Set(groups.map(({ id }) => id).filter((id) => GROUP_ID.test(id)));
  const replaced = new Map<string, string>();
  for (const { id } of groups) {
    if (GROUP_ID.test(id) || replaced.has(id)) continue;
    let value = Number(hashStringToBigInt(`${id}:${storageKey}`) & 0xffffn);
    while (used.has(toGroupId(value))) value++;
    used.add(toGroupId(value));
    replaced.set(id, toGroupId(value));
  }
  if (replaced.size === 0) return false;

  const replacement = (id: string) => replaced.get(id) ?? id;
  for (const group of groups) group.id = replacement(group.id);
  if (layout.activeGroup) layout.activeGroup = replacement(layout.activeGroup);
  for (const popout of layout.popoutGroups ?? []) {
    if (popout.gridReferenceGroup) {
      popout.gridReferenceGroup = replacement(popout.gridReferenceGroup);
    }
  }
  return true;
}
