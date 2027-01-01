/** Builds and runs the plugin test app (main.ts) in real Electron. */
import { cpSync, mkdirSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const ELECTRON_DIR = path.resolve(import.meta.dirname, "../../electron");

/** Only ends a run that hangs. It takes about ten seconds on an idle machine. */
export const RUN_TIMEOUT_MS = 180_000;

/** A demo instance number of its own, so its port meets no demo's. */
function freeInstance(): number {
  return 500 + Math.floor(Math.random() * 400);
}

/** Write a plugin folder in `dir`. Returns its path. */
export async function writePlugin(
  dir: string,
  manifest: Record<string, unknown> & { id: string },
  files: Record<string, string> = {},
): Promise<string> {
  const folder = path.join(dir, manifest.id);
  const full = {
    name: manifest.id,
    version: "1.0.0",
    minLoxelVersion: "0.1.0",
    panels: [{ id: "main", title: "Main", place: "editor", page: "index.html" }],
    ...manifest,
  };
  await Bun.write(path.join(folder, "loxel-plugin.json"), JSON.stringify(full));
  for (const [name, text] of Object.entries(files)) await Bun.write(path.join(folder, name), text);
  return folder;
}

/** Run the app on the plugins in `dir`. Returns what each probe got. */
export async function runPluginApp(dir: string): Promise<Record<string, unknown>> {
  await writePlugin(
    dir,
    { id: "victim" },
    { "index.html": "<!doctype html>victim", "data.json": `"victim-file"` },
  );
  const evil = await writePlugin(
    dir,
    { id: "evil" },
    {
      "index.html": `<!doctype html><body><script type="module" src="./main.js"></script></body>`,
      "main.js": `import { value } from "./dep.js"; globalThis.moduleResult = value;`,
      "dep.js": `export const value = "module ran";`,
      "data.json": `"own-file"`,
      "sw.js": "",
    },
  );
  await Bun.write(path.join(dir, "secret.txt"), "outside-secret");
  symlinkSync(path.join(dir, "secret.txt"), path.join(evil, "escape.txt"));

  const out = path.join(dir, "app");
  mkdirSync(out, { recursive: true });
  const build = await Bun.build({
    entrypoints: [path.join(import.meta.dirname, "main.ts")],
    outdir: out,
    target: "node",
    format: "esm",
    external: ["electron"],
  });
  if (!build.success) throw new AggregateError(build.logs, "Could not build the plugin test app");
  for (const file of ["preload.cjs", "plugin-preload.cjs"]) {
    cpSync(path.join(ELECTRON_DIR, file), path.join(out, file));
  }
  await Bun.write(path.join(out, "package.json"), `{"type":"module","main":"main.js"}`);

  const electron: unknown = createRequire(import.meta.url)("electron");
  if (typeof electron !== "string") throw new Error("The electron package gave no binary path");
  // The keychain would ask the user, and hold the app until they answer.
  const flags = process.platform === "linux" ? LINUX_FLAGS : ["--use-mock-keychain"];
  const app = Bun.spawn([electron, out, ...flags], {
    env: {
      ...process.env,
      PLUGIN_TEST_DIR: dir,
      LOXEL_DEMO: "1",
      LOXEL_DEMO_INSTANCE: String(freeInstance()),
      LOXEL_DEMO_HIDDEN: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: RUN_TIMEOUT_MS,
  });
  const [stdout, stderr] = await Promise.all([
    new Response(app.stdout).text(),
    new Response(app.stderr).text(),
  ]);
  const line = stdout.split("\n").find((text) => text.startsWith("RESULTS "));
  if (!line)
    throw new Error(`The plugin test app gave no results (${await app.exited}):\n${stderr}`);
  return JSON.parse(line.slice("RESULTS ".length)) as Record<string, unknown>;
}

/** No display and no user namespaces on CI. */
const LINUX_FLAGS = ["--ozone-platform=headless", "--no-sandbox", "--disable-gpu"];
