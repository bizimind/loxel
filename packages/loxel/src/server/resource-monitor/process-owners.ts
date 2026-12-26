/** Finds the processes Loxel runs, and what each one works for. */
import type { ProcessOwner } from "@/api/resource-usage-model";

import type { ListedProcess, TerminalMarker } from "./process-reader";

export interface OwnedProcess extends ListedProcess {
  owner: ProcessOwner;
  /** The parent process, or null if the parent has another owner. */
  ownerParent: number | null;
}

/**
 * The `roots` and all processes below them. Each process gets the owner of the closest root above
 * it. A shell, for example, belongs to its terminal and not to the terminal host.
 */
export function processesBelow(
  processes: ReadonlyMap<number, ListedProcess>,
  roots: ReadonlyMap<number, ProcessOwner>,
): Map<number, OwnedProcess> {
  /** The closest root of each process visited so far, or null if it has none. */
  const rootOf = new Map<number, number | null>();
  const findRoot = (pid: number): number | null => {
    const path: number[] = [];
    let root: number | null = null;
    for (let at = processes.get(pid); at; at = processes.get(at.parent)) {
      const known = rootOf.get(at.pid);
      if (known !== undefined) {
        root = known;
        break;
      }
      path.push(at.pid);
      // Marks it as visited, so a loop in the list cannot hang the search.
      rootOf.set(at.pid, null);
      if (roots.has(at.pid)) {
        root = at.pid;
        break;
      }
    }
    for (const passed of path) rootOf.set(passed, root);
    return root;
  };

  const owned = new Map<number, OwnedProcess>();
  for (const listed of processes.values()) {
    const root = findRoot(listed.pid);
    const owner = root === null ? undefined : roots.get(root);
    if (!owner) continue;
    owned.set(listed.pid, {
      ...listed,
      owner,
      ownerParent: listed.pid === root ? null : listed.parent,
    });
  }
  return owned;
}

/**
 * The processes that left their terminal, and everything below them. `markers` says which terminal
 * each one was started in.
 */
export function detachedProcesses(
  unowned: ReadonlyMap<number, ListedProcess>,
  markers: ReadonlyMap<number, TerminalMarker>,
): OwnedProcess[] {
  const roots = new Map<number, ProcessOwner>(
    [...markers].map(([pid, marker]) => [pid, { kind: "detached", ...marker }]),
  );
  const below = processesBelow(unowned, roots);
  return [...below.values()].map((process) => ({
    ...process,
    // A process with a marker of its own can still be below another one.
    ownerParent: below.has(process.parent) ? process.parent : null,
  }));
}
