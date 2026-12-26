import type { Database } from "bun:sqlite";

/**
 * Converts saved data from an old format to the current one.
 * See docs/STATE_AND_STORAGE.md#migrations for how to add and remove one.
 */
export interface Migration {
  /** What it converts, for the log. */
  name: string;
  /** The database's file name in the state directory. */
  database: string;
  /**
   * Converts every old row and returns how many it changed. It runs in a transaction.
   * It recognises old data by its shape, so a second run changes nothing.
   * It leaves a row it cannot read alone.
   */
  migrate: (db: Database) => number;
}
