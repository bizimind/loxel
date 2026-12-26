/**
 * Keeps what the Resource Monitor measured over the last day, also while no window has it open. See
 * docs/RESOURCE_MONITOR.md#history.
 */
import { cpus, totalmem } from "node:os";

import {
  HISTORY_KEPT_MS,
  HISTORY_SAMPLE_MS,
  type HistoryTimeline,
  type HistoryUsage,
} from "@/api/resource-history-model";

import { logger } from "../logger";
import { deleteHistoryFile, type HistoryDb, openHistory } from "./history-db";
import {
  entityKey,
  HistoryAccumulator,
  type HistoryPlaces,
  type MonitorSample,
} from "./history-sample";

const log = logger.child("server");

interface ResourceHistoryOptions {
  /** The file it is kept in. */
  path: string;
  /** Has the monitor take a sample, which then arrives at `add`. */
  sample: () => Promise<unknown>;
  places: HistoryPlaces;
}

export class ResourceHistory {
  private db: HistoryDb | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly pending: HistoryAccumulator;
  /** The keys of what the last sample had. Null before the first one. */
  private running: ReadonlySet<string> | null = null;

  constructor(private readonly options: ResourceHistoryOptions) {
    this.pending = new HistoryAccumulator(options.places);
  }

  /** Start or stop recording. Stopping deletes everything that was kept. */
  setEnabled(isEnabled: boolean): void {
    if (!isEnabled) {
      this.close();
      this.attempt("delete", () => deleteHistoryFile(this.options.path));
      return;
    }
    if (this.timer) return;
    this.attempt("open", () => {
      this.db = openHistory(this.options.path);
    });
    if (!this.db) return;
    this.timer = setInterval(() => void this.tick(), HISTORY_SAMPLE_MS);
  }

  /** Stop recording and keep the file. */
  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.db?.close();
    this.db = null;
    this.pending.clear();
    this.running = null;
  }

  /** Take a sample and write all since the last tick. */
  async tick(): Promise<void> {
    try {
      await this.options.sample();
    } catch (err) {
      log.warn("Could not take a sample for the resource history", { error: err });
      return;
    }
    const sample = this.pending.take();
    if (sample) this.attempt("write", () => this.db?.write(sample));
  }

  /** Add a sample of the monitor, whoever asked for it. */
  add(sample: MonitorSample): void {
    if (this.db) this.running = this.pending.add(sample);
  }

  timeline(): HistoryTimeline {
    const since = Date.now() - HISTORY_KEPT_MS;
    const points = this.attempt("read", () => this.db?.points(since)) ?? [];
    return { cores: cpus().length, memoryTotalBytes: totalmem(), points };
  }

  usage(from: number, to: number): HistoryUsage {
    const { running } = this;
    const rows = this.attempt("read", () => this.db?.uses(from, to)) ?? [];
    return {
      rows: rows.map(({ lastSeen, ...row }) => ({
        ...row,
        // Nothing is known to have ended before the first sample after a start.
        endedAt: !running || running.has(entityKey(row)) ? null : lastSeen,
      })),
    };
  }

  /** Delete what was kept of a worktree that is gone. */
  forgetWorktree(path: string): void {
    this.pending.forgetWorktree(path);
    this.attempt("write", () => this.db?.deleteWorktree(path));
  }

  /** Keep what there is of a worktree under its new path. */
  moveWorktree(from: string, to: string): void {
    this.pending.forgetWorktree(from);
    this.attempt("write", () => this.db?.moveWorktree(from, to));
  }

  /** The worktrees and projects it has data of. */
  worktreePaths(): string[] {
    return this.attempt("read", () => this.db?.worktreePaths()) ?? [];
  }

  /** The history is a convenience, so a broken file must not break anything else. */
  private attempt<T>(what: string, action: () => T): T | undefined {
    try {
      return action();
    } catch (err) {
      log.error(`Could not ${what} the resource history`, { error: err });
      return undefined;
    }
  }
}
