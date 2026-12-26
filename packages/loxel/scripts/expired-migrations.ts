/**
 * Prints the body of the issue that lists the migrations old enough to remove. Prints nothing when
 * there are none.
 *
 *   bun scripts/expired-migrations.ts
 *
 * It needs `gh` and a clone with all release tags, but no installed packages.
 * expired-migrations.yml runs it weekly. See packages/loxel/docs/STATE_AND_STORAGE.md#migrations.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** How long a migration stays after the first published release that has it. */
export const GRACE_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;
const REPO_ROOT = join(import.meta.dir, "../../..");
const MIGRATIONS_DIR = "packages/loxel/src/server/migrations/";
const MIGRATION_FILE = /^\d{4}-\d{2}-\d{2}-.*(?<!\.test)\.ts$/;

export interface Release {
  tag: string;
  publishedAt: Date;
}

export interface Migration {
  file: string;
  /** The release tags that have it, published or not. */
  tags: readonly string[];
}

/**
 * The migrations whose first release was published at least `GRACE_DAYS` before `now`. A migration
 * with no published release never expires, even when a tag has it, because a release can fail.
 */
export function expiredMigrations(
  migrations: readonly Migration[],
  releases: readonly Release[],
  now: Date,
): Array<{ file: string; release: Release }> {
  const oldestFirst = releases.toSorted(
    (a, b) => a.publishedAt.getTime() - b.publishedAt.getTime(),
  );
  return migrations.flatMap(({ file, tags }) => {
    const release = oldestFirst.find(({ tag }) => tags.includes(tag));
    if (!release) return [];
    const age = now.getTime() - release.publishedAt.getTime();
    return age >= GRACE_DAYS * DAY_MS ? [{ file, release }] : [];
  });
}

const lines = (text: string) => text.split("\n").filter(Boolean);

async function currentMigrations(): Promise<Migration[]> {
  const files = readdirSync(join(REPO_ROOT, MIGRATIONS_DIR)).filter((f) => MIGRATION_FILE.test(f));
  const migrations: Migration[] = [];
  for (const file of files.toSorted()) {
    const path = `${MIGRATIONS_DIR}${file}`;
    const added = await Bun.$`git log --no-renames --diff-filter=A --format=%H -- ${path}`
      .cwd(REPO_ROOT)
      .text();
    const commit = lines(added).at(-1);
    if (!commit) continue;
    const tags = await Bun.$`git tag --contains ${commit} --list ${"loxel-v*"}`
      .cwd(REPO_ROOT)
      .text();
    migrations.push({ file, tags: lines(tags) });
  }
  return migrations;
}

async function publishedReleases(): Promise<Release[]> {
  const published = `.[] | select(.draft | not) | "\\(.tag_name) \\(.published_at)"`;
  const list =
    await Bun.$`gh api --paginate repos/{owner}/{repo}/releases?per_page=100 --jq ${published}`
      .cwd(REPO_ROOT)
      .text();
  return lines(list).map((line) => {
    const [tag = "", publishedAt = ""] = line.split(" ");
    return { tag, publishedAt: new Date(publishedAt) };
  });
}

if (import.meta.main) {
  const expired = expiredMigrations(
    await currentMigrations(),
    await publishedReleases(),
    new Date(),
  );
  if (expired.length > 0) {
    console.log(`These state migrations were first released more than ${GRACE_DAYS} days ago and can be removed, as \`packages/loxel/docs/STATE_AND_STORAGE.md\` describes:
`);
    for (const { file, release } of expired) {
      const date = release.publishedAt.toISOString().slice(0, 10);
      console.log(`- [ ] \`${MIGRATIONS_DIR}${file}\`, first in ${release.tag} (${date})`);
    }
  }
}
