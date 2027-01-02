import {
  type ProcessEntry,
  type ProcessTable,
  descendantsOf,
  freezeTrees,
  listProcesses,
  listProcessesAsync,
  sameStart,
  signalIfAlive,
} from "@/lib/process-tree";

import { logger } from "./logger";
import { listMacProcesses } from "./macos-processes";

const log = logger.child("server");

/** How often a {@link ProcessTreeRecord} looks at its root's tree again. */
const RECORD_INTERVAL_MS = 5000;

/** Time between SIGTERM and SIGKILL for processes the user ends. */
const END_GRACE_MS = 3000;

/** Time after SIGKILL before giving up. A process of another user, for example, cannot be ended. */
const FORCED_END_GRACE_MS = 3000;

/** How often {@link endProcessTrees} looks at what is still running. */
const END_POLL_MS = 200;

/**
 * Every process, never an incomplete list: it rejects if they cannot be listed. macOS lists them
 * without starting `ps`, which matters for a {@link ProcessTreeRecord}. The start times are those
 * that `ps` prints. Freezing and killing use `ps`.
 */
async function listEveryProcess(): Promise<ProcessTable> {
  const processes = process.platform === "darwin" ? listMacProcesses() : null;
  if (processes) return new Map(processes.map((entry) => [entry.pid, entry]));
  return listProcessesAsync();
}

/**
 * End each process in `roots` and everything below it, whatever process groups they are in and
 * whether or not a root's parent is still there. Every process is frozen before any is killed: a
 * killed parent's children could no longer be found below it, and a frozen one starts nothing new.
 *
 * Call it while a root is alive. A process that has already left its tree, by daemonizing or because
 * its parent ended earlier, cannot be found; for a root that may exit first, keep a
 * {@link ProcessTreeRecord}. A root's number must still be its own, since an ended process's number
 * can be reused. Without a `ps` it ends only the roots. It blocks for each `ps`, a few milliseconds.
 */
export function killProcessTrees(roots: readonly number[]): void {
  const { frozen } = freezeTrees(roots);
  for (const pid of frozen) signalIfAlive(pid, "SIGKILL");
}

/**
 * End `roots` and everything below them. They get SIGTERM first, and SIGKILL after `graceMs`.
 * Rejects if some cannot be ended. A process that reuses the number of an ended root is left alone.
 *
 * Processes started meanwhile are ended too. If their parent has already exited, they are found by
 * their process group. This stops commands that keep restarting themselves.
 */
export async function endProcessTrees(
  roots: readonly { pid: number; started: number }[],
  graceMs: number = END_GRACE_MS,
): Promise<void> {
  const began = Date.now();
  /** The processes to end, with their start times. */
  const ending = new Map(roots.map(({ pid, started }) => [pid, started]));
  const asked = new Set<number>();
  /** The processes that were there at the start. Start times are not exact enough to tell. */
  let before: ReadonlyMap<number, ProcessEntry> | null = null;
  for (;;) {
    const processes = await listEveryProcess();
    before ??= processes;
    const isNew = (pid: number, { started }: ProcessEntry) => {
      const then = before?.get(pid);
      return !then || !sameStart(then.started, started);
    };
    // Forget numbers that another process has now.
    for (const [pid, started] of ending) {
      const now = processes.get(pid);
      if (now && !sameStart(now.started, started)) ending.delete(pid);
    }
    const top = [...processes].flatMap(([pid, entry]) =>
      ending.has(pid) || (ending.has(entry.group) && isNew(pid, entry)) ? [pid] : [],
    );
    const running = [...new Set([...top, ...descendantsOf(top, processes)])].filter((pid) => {
      const entry = processes.get(pid);
      if (!entry || entry.zombie) return false;
      ending.set(pid, entry.started);
      return true;
    });
    if (running.length === 0) return;
    const waited = Date.now() - began;
    if (waited >= graceMs + FORCED_END_GRACE_MS) {
      throw new Error(`Processes ${running.join(", ")} could not be ended`);
    }
    if (waited >= graceMs) {
      killProcessTrees(running);
    } else {
      for (const pid of running) {
        if (asked.has(pid)) continue;
        asked.add(pid);
        signalIfAlive(pid, "SIGTERM");
        // A frozen or suspended process gets the signal only once it runs again.
        signalIfAlive(pid, "SIGCONT");
      }
    }
    await Bun.sleep(END_POLL_MS);
  }
}

/**
 * What a process has running below it, looked at again every few seconds while it runs, so that
 * what it leaves behind when it exits on its own can still be ended. Once it has gone, its children
 * have a new parent and nothing leads from it to them.
 *
 * Not ended: a process started since the last look, one that left the tree before it, and one that
 * has moved to another process group since, as one detaching to serve others does.
 */
export class ProcessTreeRecord {
  /** Each process below the root at the last look. */
  private recorded = new Map<number, Pick<ProcessEntry, "group" | "started">>();
  /** When the root started, so a later process given its number is not taken for it. */
  private rootStarted: number | null = null;
  private looking: Promise<void> | null = null;
  private disposed = false;
  /** Whether a look has failed. Only the first failure is logged. */
  private hasFailed = false;
  private readonly timer: Timer;

  constructor(private readonly root: number) {
    this.timer = setInterval(() => void this.record(), RECORD_INTERVAL_MS);
    this.timer.unref();
  }

  /** Look at the root's tree again, or wait for the look under way. */
  record(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.looking ??= this.look().finally(() => {
      this.looking = null;
    });
    return this.looking;
  }

  /**
   * Stop looking, and end what was below the root at the last look and is still running in the same
   * process group, with everything below it now. Call it once the root has exited.
   */
  killSurvivors(): void {
    this.dispose();
    if (this.recorded.size === 0) return;
    const survivors = [...listProcesses()]
      .filter(([pid, now]) => {
        const then = this.recorded.get(pid);
        return (
          then && !now.zombie && now.group === then.group && sameStart(now.started, then.started)
        );
      })
      .map(([pid]) => pid);
    if (survivors.length > 0) killProcessTrees(survivors);
  }

  dispose(): void {
    this.disposed = true;
    clearInterval(this.timer);
  }

  private async look(): Promise<void> {
    try {
      const processes = await listEveryProcess();
      if (this.disposed) return;
      // Once the root has gone its children have moved, so keep what was found while it was there.
      const root = processes.get(this.root);
      if (!root || root.zombie) return;
      this.rootStarted ??= root.started;
      if (!sameStart(root.started, this.rootStarted)) return;
      const recorded = new Map<number, Pick<ProcessEntry, "group" | "started">>();
      for (const pid of descendantsOf([this.root], processes)) {
        const entry = processes.get(pid);
        if (entry) recorded.set(pid, { group: entry.group, started: entry.started });
      }
      this.recorded = recorded;
    } catch (err) {
      if (!this.hasFailed) log.warn("Could not record a process tree", { error: err });
      this.hasFailed = true;
    }
  }
}
