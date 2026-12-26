import { expect, test } from "bun:test";

import { expiredMigrations, GRACE_DAYS } from "./expired-migrations";

test("a migration expires its grace period after the first published release that has it", () => {
  const first = { tag: "loxel-v3", publishedAt: new Date("2026-01-10T12:00:00Z") };
  const releases = [
    { tag: "loxel-v4", publishedAt: new Date("2026-02-01T12:00:00Z") },
    first,
    { tag: "loxel-v1", publishedAt: new Date("2026-01-01T12:00:00Z") },
  ];
  const migrations = [
    // The release of loxel-v2 failed: it is a tag only.
    { file: "a.ts", tags: ["loxel-v2", "loxel-v3", "loxel-v4"] },
    { file: "b.ts", tags: ["loxel-v4"] },
    { file: "unreleased.ts", tags: ["loxel-v5"] },
  ];
  const expiry = first.publishedAt.getTime() + GRACE_DAYS * 24 * 60 * 60 * 1000;
  const expiredAt = (time: number) => expiredMigrations(migrations, releases, new Date(time));

  expect(expiredAt(expiry - 1)).toEqual([]);
  expect(expiredAt(expiry)).toEqual([{ file: "a.ts", release: first }]);
});
