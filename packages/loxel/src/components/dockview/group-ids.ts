/**
 * The ids of the editor area's groups: `g` and 4 hex digits, unique in their layout. A group keeps
 * its id for as long as it exists, so `loxel tabs` hands them out as they are.
 */
import type { SerializedDockview } from "dockview-react";

import { hashStringToBigInt } from "@/lib/hash-color";

type GridNode = SerializedDockview["grid"]["root"];
export type SavedGroup = Exclude<GridNode["data"], GridNode[]>;

const GROUP_ID = /^g[0-9a-f]{4}$/;

function toGroupId(value: number): string {
  return `g${(value & 0xffff).toString(16).padStart(4, "0")}`;
}

/** An id for a new group, as dockview's `groupIdGenerator`: it asks again for one in use. */
export function newGroupId(): string {
  const [value = 0] = crypto.getRandomValues(new Uint16Array(1));
  return toGroupId(value);
}

/** The groups under a node of a saved grid. */
export function gridGroups({ data }: GridNode): SavedGroup[] {
  return Array.isArray(data) ? data.flatMap(gridGroups) : [data];
}

/**
 * A saved layout with the numeric ids dockview gave its groups before `newGroupId` replaced, and
 * the layout itself when it has none. The new ids come from the old ones and `seed`, the layout's
 * storage key, rather than chance: a layout is read again, unsaved, each time `loxel tabs` lists a
 * worktree no window has shown yet, and must name its groups the same every time.
 */
export function withGroupIds(saved: SerializedDockview, seed: string): SerializedDockview {
  const savedIds = gridGroups(saved.grid.root).map(({ id }) => id);
  const used = new Set(savedIds.filter((id) => GROUP_ID.test(id)));
  const replaced = new Map<string, string>();
  for (const id of savedIds) {
    if (GROUP_ID.test(id) || replaced.has(id)) continue;
    let value = Number(hashStringToBigInt(`${id}:${seed}`) & 0xffffn);
    while (used.has(toGroupId(value))) value++;
    used.add(toGroupId(value));
    replaced.set(id, toGroupId(value));
  }
  if (replaced.size === 0) return saved;

  const layout = structuredClone(saved);
  const replacement = (id: string) => replaced.get(id) ?? id;
  for (const group of gridGroups(layout.grid.root)) {
    group.id = replacement(group.id);
  }
  if (layout.activeGroup) layout.activeGroup = replacement(layout.activeGroup);
  return layout;
}
