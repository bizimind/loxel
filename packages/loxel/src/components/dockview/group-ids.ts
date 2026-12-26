/**
 * The ids of the editor area's groups: `g` and 4 hex digits, unique in their layout. A group keeps
 * its id for as long as it exists, so `loxel tabs` hands them out as they are.
 */
import type { SerializedDockview } from "dockview-react";

type GridNode = SerializedDockview["grid"]["root"];
export type SavedGroup = Exclude<GridNode["data"], GridNode[]>;

/** An id for a new group, as dockview's `groupIdGenerator`: it asks again for one in use. */
export function newGroupId(): string {
  const [value = 0] = crypto.getRandomValues(new Uint16Array(1));
  return `g${value.toString(16).padStart(4, "0")}`;
}

/** The groups under a node of a saved grid. */
export function gridGroups({ data }: GridNode): SavedGroup[] {
  return Array.isArray(data) ? data.flatMap(gridGroups) : [data];
}

/** The groups floating over the grid or in a popout window, which holds one or a grid of them. */
export function detachedGroups({
  floatingGroups = [],
  popoutGroups = [],
}: SerializedDockview): SavedGroup[] {
  return [...floatingGroups, ...popoutGroups].flatMap((window) => [
    ...(window.data ? [window.data] : []),
    ...(window.grid ? gridGroups(window.grid.root) : []),
  ]);
}
