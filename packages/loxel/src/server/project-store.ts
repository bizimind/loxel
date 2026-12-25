import { Database } from "bun:sqlite";
import { existsSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";

import { z } from "zod";

import type { Project, ProjectsData } from "@/api/project-model";

import { config } from "./config";
import { getGitRoot, isBareRepo } from "./git-commands";

const DB_PATH = join(config.stateDir, "projects.db");

const ProjectRowSchema = z.object({
  id: z.string(),
  path: z.string(),
  name: z.string(),
  added_at: z.string(),
});

let db: Database | null = null;

function getDb(): Database {
  if (db) return db;

  if (!existsSync(config.stateDir)) {
    mkdirSync(config.stateDir, { recursive: true });
  }

  db = new Database(DB_PATH);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(`CREATE TABLE IF NOT EXISTS projects (
    id TEXT PRIMARY KEY,
    path TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    added_at TEXT NOT NULL
  )`);
  return db;
}

export async function loadProjects(): Promise<ProjectsData> {
  const rows = getDb()
    .prepare("SELECT id, path, name, added_at FROM projects")
    .all()
    .map((raw) => ProjectRowSchema.parse(raw));

  const projects: Project[] = [];
  for (const row of rows) {
    let isBare = false;
    try {
      isBare = await isBareRepo(row.path);
    } catch {
      // Keep project with default isBare=false for unreachable paths
    }
    projects.push({ id: row.id, path: row.path, name: row.name, addedAt: row.added_at, isBare });
  }
  return { projects };
}

export async function addProject(path: string, name?: string): Promise<Project> {
  const resolvedPath = await getGitRoot(path);
  const d = getDb();

  // INSERT OR IGNORE handles the race where two processes add the same path concurrently.
  // The loser's insert is silently ignored, and the re-SELECT below returns the winner's row.
  const id = crypto.randomUUID();
  const projectName = name ?? basename(resolvedPath);
  const addedAt = new Date().toISOString();
  d.prepare("INSERT OR IGNORE INTO projects (id, path, name, added_at) VALUES (?, ?, ?, ?)").run(
    id,
    resolvedPath,
    projectName,
    addedAt,
  );

  const row = ProjectRowSchema.parse(
    d.prepare("SELECT id, path, name, added_at FROM projects WHERE path = ?").get(resolvedPath),
  );

  let isBare = false;
  try {
    isBare = await isBareRepo(resolvedPath);
  } catch {
    // default false
  }
  return { id: row.id, path: row.path, name: row.name, addedAt: row.added_at, isBare };
}

export async function removeProject(id: string): Promise<void> {
  getDb().prepare("DELETE FROM projects WHERE id = ?").run(id);
}

export async function updateProject(id: string, updates: { name?: string }): Promise<Project> {
  const d = getDb();

  if (updates.name !== undefined) {
    d.prepare("UPDATE projects SET name = ? WHERE id = ?").run(updates.name, id);
  }

  const raw = d.prepare("SELECT id, path, name, added_at FROM projects WHERE id = ?").get(id);
  if (!raw) throw new Error(`Project not found: ${id}`);
  const row = ProjectRowSchema.parse(raw);

  let isBare = false;
  try {
    isBare = await isBareRepo(row.path);
  } catch {
    // default false
  }
  return { id: row.id, path: row.path, name: row.name, addedAt: row.added_at, isBare };
}
