import { afterAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const stateDir = await mkdtemp(join(tmpdir(), "project-store-state-"));
process.env.LOXEL_STATE_DIR = stateDir;
const { addProject, loadProjects, removeProject } = await import("./project-store");

afterAll(async () => {
  await rm(stateDir, { recursive: true, force: true });
});

test("removing every project leaves none, whatever an old projects.json lists", async () => {
  const old = { id: "old", path: "/repos/old", name: "old", addedAt: "2026-01-01T00:00:00.000Z" };
  await Bun.write(join(stateDir, "projects.json"), JSON.stringify({ projects: [old] }));

  const added = await addProject(import.meta.dir);
  expect((await loadProjects()).projects.map((p) => p.id)).toEqual([added.id]);
  await removeProject(added.id);

  expect((await loadProjects()).projects).toEqual([]);
});
