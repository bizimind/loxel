/** Helpers for migrations of the center layouts saved in `stores.db`. */
import type { Database } from "bun:sqlite";

import { z } from "zod";

import {
  CENTER_LAYOUT_SCOPE,
  layoutCanonicalKey,
  layoutKeyWorktree,
  layoutSessionSuffix,
} from "@/lib/layout-key-schema";

import { logger } from "../logger";

const log = logger.child("server");

/** The parts of dockview's `SerializedDockview` that migrations read. Other fields are kept. */
const GroupSchema = z.looseObject({ id: z.string() });
const GridNodeSchema = z.looseObject({
  get data(): z.ZodUnion<[typeof GroupSchema, z.ZodArray<typeof GridNodeSchema>]> {
    return z.union([GroupSchema, z.array(GridNodeSchema)]);
  },
});
const GridSchema = z.looseObject({ root: GridNodeSchema });
const DetachedWindowSchema = z.looseObject({
  data: GroupSchema.optional(),
  grid: GridSchema.optional(),
  gridReferenceGroup: z.string().optional(),
});
const CenterLayoutSchema = z.looseObject({
  grid: GridSchema,
  panels: z.record(
    z.string(),
    z.looseObject({ contentComponent: z.string().optional(), renderer: z.string().optional() }),
  ),
  activeGroup: z.string().optional(),
  floatingGroups: z.array(DetachedWindowSchema).optional(),
  popoutGroups: z.array(DetachedWindowSchema).optional(),
});
/** Only version 1 matters. The app discards layouts of any other version. */
const RowSchema = z.looseObject({ version: z.literal(1), data: CenterLayoutSchema });

export type GridNode = z.infer<typeof GridNodeSchema>;
export type CenterLayout = z.infer<typeof CenterLayoutSchema>;

/** The worktree path, or Home's key, of a center layout row. Null for other rows. */
function centerStorageKey(key: string): string | null {
  const storageKey = layoutKeyWorktree(key);
  if (storageKey === null) return null;
  const isCenter =
    key === layoutCanonicalKey(CENTER_LAYOUT_SCOPE, storageKey) ||
    layoutSessionSuffix(key) === `${CENTER_LAYOUT_SCOPE}:${storageKey}`;
  return isCenter ? storageKey : null;
}

function parseRow(value: string): z.infer<typeof RowSchema> | null {
  try {
    return RowSchema.parse(JSON.parse(value));
  } catch {
    return null;
  }
}

/**
 * Run `convert` on each saved center layout. It changes the layout in place and returns whether it
 * did. Returns how many rows changed.
 *
 * `updated_at` must stay the same. `recoverOrphanLayoutSessions` uses it to find the latest layout.
 */
export function convertCenterLayouts(
  db: Database,
  convert: (layout: CenterLayout, storageKey: string) => boolean,
): number {
  const rows = db
    .query<{ key: string; value: string }, []>(
      "SELECT key, value FROM stores WHERE key LIKE 'layout:%'",
    )
    .all();
  const update = db.prepare("UPDATE stores SET value = ? WHERE key = ?");
  let converted = 0;
  for (const { key, value } of rows) {
    const storageKey = centerStorageKey(key);
    if (storageKey === null) continue;
    const row = parseRow(value);
    if (!row) {
      log.debug("Left a center layout that could not be read alone", { key });
      continue;
    }
    if (!convert(row.data, storageKey)) continue;
    update.run(JSON.stringify(row), key);
    converted++;
  }
  return converted;
}
