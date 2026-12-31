import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { layoutCanonicalKey, layoutSessionKey } from "@/lib/layout-key-schema";

import type { Migration } from "./migration";
import { MIGRATIONS, runMigrations } from "./run-migrations";

const WINDOW = "11111111-2222-3333-4444-555555555555";
const SAVED_AT = "2026-01-02T03:04:05.000Z";
const CANONICAL = layoutCanonicalKey("center", "/repo/a:b");
const SESSION = layoutSessionKey(WINDOW, "center", "home");

let stateDir: string;
let db: Database;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "loxel-migrations-"));
  db = new Database(join(stateDir, "stores.db"));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("CREATE TABLE stores (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT)");
});
afterEach(() => {
  db.close();
  rmSync(stateDir, { recursive: true, force: true });
});

function put(key: string, value: unknown): void {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  db.prepare("INSERT INTO stores VALUES (?, ?, ?)").run(key, text, SAVED_AT);
}

const allRows = (from = db) => from.query("SELECT * FROM stores ORDER BY key").all();

function layoutAt(key: string): unknown {
  const row = db
    .query<{ value: string }, [string]>("SELECT value FROM stores WHERE key = ?")
    .get(key);
  return JSON.parse(row!.value);
}

function backupRows(): unknown[] {
  using backup = new Database(join(stateDir, "stores.db.backup"), { readonly: true });
  return allRows(backup);
}
const hasBackup = () => existsSync(join(stateDir, "stores.db.backup"));

const leaf = (id: string) => ({ type: "leaf", data: { id, views: [], locked: true }, size: 5 });
const branch = (...data: object[]) => ({ type: "branch", data, size: 9 });
const saved = (root: object, rest: object = {}, version = 1) => ({
  version,
  data: { grid: { root, width: 10, height: 9, orientation: "HORIZONTAL" }, panels: {}, ...rest },
});

/** A layout naming its groups in every place a layout can, with the ids `ids` gives. */
const everywhere = (ids: readonly string[]) => {
  const [a, b, c, d, e, f] = ids as [string, string, string, string, string, string];
  return saved(branch(leaf(a), branch(leaf(b), leaf("g0001"))), {
    activeGroup: b,
    floatingGroups: [
      { data: { id: c, views: [] }, position: { top: 1, left: 1 } },
      { grid: { root: branch(leaf(d), leaf(e)) } },
    ],
    popoutGroups: [{ data: { id: f, views: [] }, gridReferenceGroup: a, position: null }],
  });
};
const NUMERIC = ["1", "2", "3", "4", "5", "6"];

test("every dated file is in the list, oldest first", async () => {
  const files = readdirSync(import.meta.dir)
    .filter((file) => /^\d{4}-\d{2}-\d{2}-.*(?<!\.test)\.ts$/.test(file))
    .toSorted();
  const exported = await Promise.all(files.map((file) => import(`./${file}`)));
  const listed = MIGRATIONS.map((migration) =>
    exported.findIndex((module) => Object.values(module).includes(migration)),
  );
  expect(listed.toSorted((a, b) => a - b)).toEqual(files.map((_, index) => index));
  const dates = listed.map((index) => files[index]!.slice(0, 10));
  expect(dates).toEqual(dates.toSorted());
});

describe("center group ids", () => {
  test("gives numeric groups the ids they had when converted on each read", () => {
    put(CANONICAL, everywhere(NUMERIC));
    put(SESSION, everywhere(NUMERIC));
    runMigrations(stateDir);
    // As the conversion on read gave them (#1678).
    expect(layoutAt(CANONICAL)).toEqual(
      everywhere(["g5c92", "g0f53", "gc214", "g74d5", "g2796", "gda57"]),
    );
    expect(layoutAt(SESSION)).toEqual(
      everywhere(["gbe88", "g9727", "g6fc6", "g4865", "g2104", "gf9a3"]),
    );
  });

  test("avoids an id the layout already has", () => {
    put(SESSION, saved(branch(leaf("gbe88"), leaf("1"))));
    runMigrations(stateDir);
    expect(layoutAt(SESSION)).toEqual(saved(branch(leaf("gbe88"), leaf("gbe89"))));
  });
});

test("browser panels get the always renderer, and other panels keep theirs", () => {
  const params = { url: "http://localhost/" };
  const panels = (rest: object) => ({
    panels: {
      a: { id: "a", contentComponent: "browser", tabComponent: "browserTab", params, ...rest },
      b: { id: "b", contentComponent: "browser", renderer: "always" },
      c: { id: "c", contentComponent: "terminal" },
      d: { id: "d", contentComponent: "terminal", renderer: "onlyWhenVisible" },
    },
  });
  put(CANONICAL, saved(leaf("g0001"), panels({})));
  put(SESSION, saved(leaf("g0001"), panels({ renderer: "onlyWhenVisible" })));
  runMigrations(stateDir);
  const converted = saved(leaf("g0001"), panels({ renderer: "always" }));
  expect(layoutAt(CANONICAL)).toEqual(converted);
  expect(layoutAt(SESSION)).toEqual(converted);
});

describe("runMigrations", () => {
  const OLD = saved(leaf("1"), { panels: { a: { id: "a", contentComponent: "browser" } } });

  test("keeps each row's updated_at, which crash recovery compares", () => {
    put(CANONICAL, OLD);
    runMigrations(stateDir);
    expect(layoutAt(CANONICAL)).not.toEqual(OLD);
    expect(db.query("SELECT DISTINCT updated_at FROM stores").values()).toEqual([[SAVED_AT]]);
  });

  test("backs the database up once, as it was before the first migration", () => {
    put(CANONICAL, OLD);
    writeFileSync(join(stateDir, "stores.db.backup"), "an earlier backup");
    const before = allRows();
    runMigrations(stateDir);
    expect(allRows()).not.toEqual(before);
    expect(backupRows()).toEqual(before);
    expect(readdirSync(stateDir).filter((file) => file.includes("backup"))).toEqual([
      "stores.db.backup",
    ]);
  });

  test("changes nothing the second time, the backup included", () => {
    put(CANONICAL, OLD);
    const before = allRows();
    runMigrations(stateDir);
    const converted = allRows();
    runMigrations(stateDir);
    expect(allRows()).toEqual(converted);
    expect(backupRows()).toEqual(before);
  });

  test("leaves everything that is not an old center layout as it is, with no backup", () => {
    put(CANONICAL, saved(leaf("g0001")));
    put(layoutCanonicalKey("outer", "/repo"), OLD);
    put(layoutSessionKey(WINDOW, "outer", "center:/repo"), OLD);
    put(layoutCanonicalKey("center", "/another-version"), { ...OLD, version: 2 });
    put("settings", OLD);
    const before = allRows();
    runMigrations(stateDir);
    expect(allRows()).toEqual(before);
    expect(hasBackup()).toBe(false);
  });

  test("leaves a malformed layout alone and converts the others", () => {
    const malformed = [
      "",
      "{not json",
      "null",
      '{"version":1}',
      '{"version":1,"data":{"grid":{"root":{"data":[{"data":7}]}},"panels":{}}}',
    ];
    for (const [i, value] of malformed.entries())
      put(layoutCanonicalKey("center", `/bad${i}`), value);
    put(CANONICAL, OLD);
    runMigrations(stateDir);
    const bad = db.query("SELECT value FROM stores WHERE key LIKE '%/bad%' ORDER BY key").values();
    expect(bad.flat()).toEqual(malformed);
    expect(layoutAt(CANONICAL)).toMatchObject({ data: { panels: { a: { renderer: "always" } } } });
  });

  test("a migration that fails partway changes nothing, and the next one still runs", () => {
    put("a", "old");
    put("b", "old");
    const failing: Migration = {
      name: "failing",
      database: "stores.db",
      migrate: (conn) => {
        conn.exec("UPDATE stores SET value = 'half' WHERE key = 'a'");
        throw new Error("partway");
      },
    };
    const before = allRows();
    runMigrations(stateDir, [failing]);
    expect(allRows()).toEqual(before);
    expect(hasBackup()).toBe(false);

    const working: Migration = {
      name: "working",
      database: "stores.db",
      migrate: (conn) =>
        conn.prepare("UPDATE stores SET value = 'new' WHERE key = 'b'").run().changes,
    };
    runMigrations(stateDir, [failing, working]);
    expect(db.query("SELECT value FROM stores ORDER BY key").values()).toEqual([["old"], ["new"]]);
  });

  test("changes nothing when it cannot back up", () => {
    put(CANONICAL, OLD);
    // A directory with something in it, which the backup cannot replace.
    const blocker = join(stateDir, "stores.db.backup", "file");
    mkdirSync(join(stateDir, "stores.db.backup"));
    writeFileSync(blocker, "");
    const before = allRows();
    runMigrations(stateDir);
    expect(allRows()).toEqual(before);
  });

  test("does not create a database, and survives one it cannot read", () => {
    const empty = mkdtempSync(join(tmpdir(), "loxel-migrations-"));
    try {
      runMigrations(empty);
      expect(readdirSync(empty)).toEqual([]);
      writeFileSync(join(empty, "stores.db"), "not a database, whatever its name says".repeat(99));
      runMigrations(empty);
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
