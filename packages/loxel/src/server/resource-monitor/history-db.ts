/** The SQLite file of the Resource Monitor's history. See docs/RESOURCE_MONITOR.md#history. */
import { Database, SQLiteError } from "bun:sqlite";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

import { z } from "zod";

import {
  HISTORY_KEPT_MS,
  HISTORY_SLOT_MS,
  type HistoryEntity,
  HistoryEntitySchema,
  type HistoryPoint,
  type HistoryUsageRow,
} from "@/api/resource-history-model";

import { logger } from "../logger";
import { entityKey, type HistorySample } from "./history-sample";

const log = logger.child("server");

/** A larger file loses its oldest slots early. A day of 100 busy terminals takes a fraction of it. */
const MAX_BYTES = 100 * 1024 ** 2;
/** The part of the slots that is then deleted. */
const DROPPED_SHARE = 0.25;

/** Raise it with every change to {@link SCHEMA}. A file of another version starts empty. */
const SCHEMA_VERSION = 1;

const SCHEMA = `
  CREATE TABLE points (
    at INTEGER PRIMARY KEY,
    duration_ms REAL NOT NULL,
    machine_cpu REAL,
    loxel_cpu REAL NOT NULL,
    machine_memory REAL,
    loxel_memory REAL NOT NULL
  );
  CREATE TABLE entities (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    worktree_path TEXT,
    last_seen INTEGER NOT NULL
  );
  -- cpu and memory are multiplied by the ms they lasted, so that slots can be added up.
  CREATE TABLE uses (
    slot INTEGER NOT NULL,
    entity INTEGER NOT NULL,
    cpu REAL NOT NULL,
    cpu_peak REAL NOT NULL,
    memory REAL NOT NULL,
    memory_peak REAL NOT NULL,
    PRIMARY KEY (slot, entity)
  ) WITHOUT ROWID;
`;

const PointRowSchema = z.object({
  at: z.number(),
  duration_ms: z.number(),
  machine_cpu: z.number().nullable(),
  loxel_cpu: z.number(),
  machine_memory: z.number().nullable(),
  loxel_memory: z.number(),
});

const UseRowSchema = z.object({
  key: z.string(),
  last_seen: z.number(),
  cpu: z.number(),
  cpu_peak: z.number(),
  memory: z.number(),
  memory_peak: z.number(),
});

const DurationSchema = z.object({ ms: z.number().nullable() });
const NumberRowSchema = z.object({ value: z.number().nullable() });
const KeyRowSchema = z.object({ key: z.string() });
const PathRowSchema = z.object({ worktree_path: z.string() });

const slotOf = (at: number) => Math.floor(at / HISTORY_SLOT_MS);

/** The reverse of `entityKey`. */
function parseEntityKey(key: string): HistoryEntity {
  const parts: unknown = JSON.parse(key);
  const [kind, worktreePath, name, program] = Array.isArray(parts) ? parts : [];
  return HistoryEntitySchema.parse({ kind, worktreePath, name, program });
}

export function deleteHistoryFile(path: string): void {
  for (const file of [path, `${path}-wal`, `${path}-shm`]) rmSync(file, { force: true });
}

/** Opens the history at `path`. A file that is broken is replaced by an empty one. */
export function openHistory(path: string): HistoryDb {
  try {
    return new HistoryDb(path);
  } catch (err) {
    const isBroken =
      err instanceof SQLiteError && /^SQLITE_(?:NOTADB|CORRUPT)/.test(err.code ?? "");
    if (!isBroken) throw err;
    log.warn("The resource history could not be read, so it starts again", { error: err });
    deleteHistoryFile(path);
    return new HistoryDb(path);
  }
}

export class HistoryDb {
  private readonly db: Database;
  private readonly ids = new Map<string, number>();
  /** The slot of the last write. Old data is deleted when a new one starts. */
  private latestSlot: number | null = null;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    try {
      this.db.exec("PRAGMA journal_mode = WAL");
      this.db.exec("PRAGMA busy_timeout = 5000");
      // A power loss may cost the last samples. A crash of Loxel loses nothing.
      this.db.exec("PRAGMA synchronous = NORMAL");
      this.createTables();
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }

  write(sample: HistorySample): void {
    try {
      this.insert(sample);
    } catch (err) {
      // What it added was undone, so these ids may go to others now.
      this.ids.clear();
      this.latestSlot = null;
      throw err;
    }
  }

  private insert({ point, uses, seen }: HistorySample): void {
    const slot = slotOf(point.at);
    this.db.transaction(() => {
      if (slot !== this.latestSlot) this.deleteOld(point.at);
      this.latestSlot = slot;
      this.db
        .query("INSERT OR REPLACE INTO points VALUES (?, ?, ?, ?, ?, ?)")
        .run(
          point.at,
          point.durationMs,
          point.machineCpu,
          point.loxelCpu,
          point.machineMemory,
          point.loxelMemory,
        );
      const upsert = this.db.query(
        `INSERT INTO uses VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT DO UPDATE SET
           cpu = cpu + excluded.cpu,
           cpu_peak = max(cpu_peak, excluded.cpu_peak),
           memory = memory + excluded.memory,
           memory_peak = max(memory_peak, excluded.memory_peak)`,
      );
      for (const { entity, cpu, memory } of uses) {
        const { durationMs } = point;
        const id = this.idOf(entity, point.at);
        upsert.run(slot, id, cpu * durationMs, cpu, memory * durationMs, memory);
      }
      const see = this.db.query("UPDATE entities SET last_seen = ? WHERE key = ?");
      for (const key of seen) see.run(point.at, key);
    })();
  }

  points(since: number): HistoryPoint[] {
    const rows = this.db.query("SELECT * FROM points WHERE at > ? ORDER BY at").all(since);
    return rows.map((row) => {
      const point = PointRowSchema.parse(row);
      return {
        at: point.at,
        durationMs: point.duration_ms,
        machineCpu: point.machine_cpu,
        loxelCpu: point.loxel_cpu,
        machineMemory: point.machine_memory,
        loxelMemory: point.loxel_memory,
      };
    });
  }

  /** The use of everything in the slots from `from` up to `to`, averaged over the recorded time. */
  uses(from: number, to: number): (Omit<HistoryUsageRow, "endedAt"> & { lastSeen: number })[] {
    const [first, end] = [slotOf(from), Math.ceil(to / HISTORY_SLOT_MS)];
    const { ms } = DurationSchema.parse(
      this.db
        .query("SELECT sum(duration_ms) AS ms FROM points WHERE at >= ? AND at < ?")
        .get(first * HISTORY_SLOT_MS, end * HISTORY_SLOT_MS),
    );
    if (!ms) return [];
    const rows = this.db
      .query(
        `SELECT key, last_seen, sum(cpu) AS cpu, max(cpu_peak) AS cpu_peak,
           sum(memory) AS memory, max(memory_peak) AS memory_peak
         FROM uses JOIN entities ON entities.id = uses.entity
         WHERE slot >= ? AND slot < ? GROUP BY entity`,
      )
      .all(first, end);
    return rows.map((row) => {
      const use = UseRowSchema.parse(row);
      return {
        ...parseEntityKey(use.key),
        lastSeen: use.last_seen,
        cpu: use.cpu / ms,
        cpuPeak: use.cpu_peak,
        memory: use.memory / ms,
        memoryPeak: use.memory_peak,
      };
    });
  }

  worktreePaths(): string[] {
    return this.db
      .query("SELECT DISTINCT worktree_path FROM entities WHERE worktree_path IS NOT NULL")
      .all()
      .map((row) => PathRowSchema.parse(row).worktree_path);
  }

  deleteWorktree(path: string): void {
    this.db.transaction(() => {
      this.db
        .query("DELETE FROM uses WHERE entity IN (SELECT id FROM entities WHERE worktree_path = ?)")
        .run(path);
      this.db.query("DELETE FROM entities WHERE worktree_path = ?").run(path);
    })();
    this.ids.clear();
  }

  moveWorktree(from: string, to: string): void {
    const rows = this.db.query("SELECT key FROM entities WHERE worktree_path = ?").all(from);
    this.db.transaction(() => {
      for (const row of rows) {
        const { key } = KeyRowSchema.parse(row);
        const moved = entityKey({ ...parseEntityKey(key), worktreePath: to });
        // One that is already there at the new path stays, and the old one is deleted below.
        this.db
          .query("UPDATE OR IGNORE entities SET key = ?, worktree_path = ? WHERE key = ?")
          .run(moved, to, key);
      }
      this.deleteWorktree(from);
    })();
  }

  /** Nothing is migrated, since all of it is deleted after a day anyway. */
  private createTables(): void {
    this.db.transaction(() => {
      const version = this.numberOf("SELECT user_version AS value FROM pragma_user_version");
      if (version === SCHEMA_VERSION) return;
      for (const table of ["points", "entities", "uses"]) {
        this.db.exec(`DROP TABLE IF EXISTS ${table}`);
      }
      this.db.exec(SCHEMA);
      this.db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    })();
  }

  private idOf(entity: HistoryEntity, at: number): number {
    const key = entityKey(entity);
    const known = this.ids.get(key);
    if (known !== undefined) return known;
    this.db
      .query("INSERT OR IGNORE INTO entities (key, worktree_path, last_seen) VALUES (?, ?, ?)")
      .run(key, entity.worktreePath, at);
    const id = this.numberOf("SELECT id AS value FROM entities WHERE key = ?", key) ?? 0;
    this.ids.set(key, id);
    return id;
  }

  private numberOf(sql: string, ...params: string[]): number | null {
    return NumberRowSchema.parse(this.db.query(sql).get(...params)).value;
  }

  private deleteOld(now: number): void {
    this.deleteBefore(slotOf(now - HISTORY_KEPT_MS));
    const usedPages =
      (this.numberOf("SELECT page_count AS value FROM pragma_page_count") ?? 0) -
      (this.numberOf("SELECT freelist_count AS value FROM pragma_freelist_count") ?? 0);
    const pageSize = this.numberOf("SELECT page_size AS value FROM pragma_page_size") ?? 0;
    if (usedPages * pageSize <= MAX_BYTES) return;
    const oldest = this.numberOf("SELECT min(slot) AS value FROM uses");
    if (oldest === null) return;
    this.deleteBefore(oldest + Math.ceil((slotOf(now) - oldest) * DROPPED_SHARE));
  }

  private deleteBefore(slot: number): void {
    this.db.query("DELETE FROM points WHERE at < ?").run(slot * HISTORY_SLOT_MS);
    this.db.query("DELETE FROM uses WHERE slot < ?").run(slot);
    this.db.exec("DELETE FROM entities WHERE id NOT IN (SELECT entity FROM uses)");
    this.ids.clear();
  }
}
