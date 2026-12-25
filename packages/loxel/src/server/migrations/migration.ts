import type { Database } from "bun:sqlite";

/**
 * A one-time conversion of saved data to the format the code reads today. How to add and remove one:
 * docs/STATE_AND_STORAGE.md#migrations.
 */
export interface Migration {
  /** What it converts, for the log. */
  name: string;
  /** The database's file name in the state directory. */
  database: string;
  /**
   * Converts every old row, inside a transaction, and returns how many it changed. Old data is
   * recognised by its shape, so a second run changes nothing. A row it cannot read is left alone.
   */
  migrate: (db: Database) => number;
}
