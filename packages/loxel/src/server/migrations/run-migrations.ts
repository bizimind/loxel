/**
 * Converts data saved by older versions. ../index.ts runs this before any other module reads the
 * data, so the rest of the code knows only the current format.
 */
import { Database } from "bun:sqlite";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { logger } from "../logger";
import { browserPanelRenderer } from "./2026-12-25-browser-panel-renderer";
import { centerGroupIds } from "./2026-12-25-center-group-ids";
import type { Migration } from "./migration";

const log = logger.child("server");

/** Every migration, oldest first. */
export const MIGRATIONS: readonly Migration[] = [centerGroupIds, browserPanelRenderer];

/**
 * Run each migration in its own transaction. A failed one changes nothing and runs again at the
 * next start. It does not stop the server from starting.
 */
export function runMigrations(stateDir: string, migrations = MIGRATIONS): void {
  const backedUp = new Set<string>();
  for (const { name, database, migrate } of migrations) {
    const path = join(stateDir, database);
    if (!existsSync(path)) continue;
    try {
      using db = new Database(path);
      db.exec("PRAGMA journal_mode = WAL");
      db.exec("PRAGMA busy_timeout = 5000");
      const converted = db
        .transaction(() => {
          const count = migrate(db);
          if (count > 0 && !backedUp.has(path)) {
            backUp(path);
            backedUp.add(path);
          }
          return count;
        })
        .immediate();
      if (converted > 0) log.info(`Migrated ${converted} row(s) of ${database}: ${name}`);
    } catch (err) {
      log.error(`Could not migrate ${database}, left as it was: ${name}`, { error: err });
    }
  }
}

/**
 * Copy the database to `<path>.backup`, replacing the previous backup. The migration has not
 * committed yet, so this second connection still reads the old data.
 */
function backUp(path: string): void {
  const backup = `${path}.backup`;
  // Keep the previous backup until the new one is complete.
  const partial = `${backup}.partial`;
  rmSync(partial, { force: true });
  using db = new Database(path, { readonly: true });
  db.prepare("VACUUM INTO ?").run(partial);
  renameSync(partial, backup);
}
