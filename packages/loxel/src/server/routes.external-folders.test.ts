import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import type { WsMessage } from "@/api/ws-protocol";

import { ExternalFilesService } from "./external-files-service";
import { ExternalFolderRegistry, ExternalFoldersService } from "./external-folders-service";
import { FileOperationsHistory, FileOperationsService } from "./file-operations-service";
import { NodeModulesChanges } from "./node-modules-changes";
import { ProjectFilesService } from "./project-files-service";
import type { RouteContext } from "./routes";
import { handleRequest } from "./routes";
import type { ProjectState, ResolvedFilePath, WorktreeResources } from "./server-state";
import { externalFolderConflict, worktreeTree } from "./server-state";

describe("Others folders routes", () => {
  let root: string;
  let wt: string;
  let folder: string;
  let resources: WorktreeResources;
  let ctx: RouteContext;
  let sent: Array<{ windowId: string | null; msg: WsMessage }>;
  let windowConnected: boolean;

  beforeEach(async () => {
    root = realpathSync(await mkdtemp(join(tmpdir(), "loxel-others-")));
    wt = join(root, "project");
    folder = join(root, "notes");
    await mkdir(join(wt, "src"), { recursive: true });
    await mkdir(join(folder, "sub"), { recursive: true });
    await writeFile(join(folder, "a.md"), "a");
    await writeFile(join(folder, "sub", "b.md"), "b");

    const fileOpsHistory = new FileOperationsHistory();
    const externalFoldersService = new ExternalFoldersService({
      wtPath: wt,
      history: fileOpsHistory,
      registry: new ExternalFolderRegistry({
        onDirChanged: () => {},
        onFileChanged: () => {},
        onFileMoved: () => {},
      }),
      storage: { load: () => [], save: () => {} },
      conflict: () => null,
      onListChanged: () => {},
    });
    const externalFilesService = new ExternalFilesService(
      () => {},
      () => {},
    );
    externalFilesService.start();
    const filesService = new ProjectFilesService(wt, () => {}, undefined, undefined, {
      gitStatus: false,
    });
    await filesService.start();
    resources = {
      projectPath: wt,
      worktreeWatcher: null,
      filesService,
      nodeModulesChanges: new NodeModulesChanges(wt, () => {}),
      fileOpsService: new FileOperationsService(wt, { git: false, history: fileOpsHistory }),
      fileOpsHistory,
      detachedFilesService: {} as WorktreeResources["detachedFilesService"],
      externalFilesService,
      externalFoldersService,
      subscribers: new Set(),
      unsubscribeToolchainStatuses: [],
    };

    sent = [];
    windowConnected = true;
    const project = { cwd: wt, worktreesDir: join(wt, ".worktrees") } as ProjectState;
    ctx = {
      broadcastToSubscribers: () => {},
      broadcastToProject: () => {},
      broadcastAll: () => {},
      sendToActiveWindow: (windowId, msg) => {
        sent.push({ windowId, msg });
        return windowConnected;
      },
      openInActiveWindow: (windowId, msg) => {
        sent.push({ windowId, msg });
        return windowConnected;
      },
      sendToWorktreeWindows: () => false,
      externalFolderConflict: (path) => externalFolderConflict([project], path, "/home/me"),
      getProject: () => undefined,
      findProjectForPath: (path) =>
        path === wt || path.startsWith(wt + "/") ? project : undefined,
      getWorktreeResources: (path) => (path === wt ? resources : undefined),
      suspendWorktreeWatchers: async () => async () => {},
      completeWorktreeRemoval: () => {},
      resolveFilePath: (path): ResolvedFilePath | null => {
        if (path.startsWith(wt + "/")) {
          const tree = worktreeTree(wt, resources);
          return { type: "tree", wtPath: wt, resources, tree, relativePath: relative(wt, path) };
        }
        if (resources.externalFilesService.hasFile(path)) {
          return { type: "external", wtPath: wt, resources, absolutePath: path };
        }
        const owner = externalFoldersService.find(path);
        if (!owner) return null;
        const relativePath = relative(owner.root, path);
        return { type: "tree", wtPath: wt, resources, tree: owner, relativePath };
      },
      initializeProject: async () => ({ project: {} as never, worktrees: [] }),
      teardownProject: () => {},
      isShuttingDown: () => false,
      resolveSchema: async () => ({}),
      schemaConsent: {} as never,
      ensureSchemas: async () => {},
      updateYamlSchemas: () => {},
      updateTomlSchemas: () => {},
      formatContent: async () => ({ content: null }),
      getDetectedFormatters: () => [],
      activeWindow: () => null,
      homeDrafts: {} as never,
      startTerminal: async () => {},
      listTerminals: async () => ({ terminals: [] }),
      notifications: () => [],
      askWindowTabs: async () => null,
      runTabsCommand: async () => null,
      queueForWindow: () => "full",
      dropQueuedTerminal: () => {},
      agentTerminals: {} as never,
      agentTerminalPolicy: () => "run",
      browserControl: {} as never,
    };
  });

  afterEach(async () => {
    resources.filesService.stop();
    resources.externalFilesService.stop();
    resources.externalFoldersService.stop();
    await rm(root, { recursive: true, force: true });
  });

  describe("POST /api/external-folders/add", () => {
    test("opens a folder and lists it before individually opened files", async () => {
      const outsideFile = join(root, "loose.md");
      await writeFile(outsideFile, "x");
      resources.externalFilesService.addFile(outsideFile);

      const res = await post("/api/external-folders/add", { wt, path: folder });

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ root: folder });
      const others = await (await get(`/api/external-files?wt=${encodeURIComponent(wt)}`)).json();
      expect(others).toEqual([
        { name: "notes", path: folder, isDir: true, status: "normal" },
        { name: "loose.md", path: outsideFile, isDir: false, status: "normal" },
      ]);
    });

    test("stops tracking open files the folder now contains", async () => {
      resources.externalFilesService.addFile(join(folder, "a.md"));

      await post("/api/external-folders/add", { wt, path: folder });

      expect(resources.externalFilesService.listFiles()).toEqual([]);
    });

    test("rejects a folder inside a project", async () => {
      const res = await post("/api/external-folders/add", { wt, path: join(wt, "src") });
      expect(res.status).toBe(409);
    });

    test("rejects a folder containing a project", async () => {
      const res = await post("/api/external-folders/add", { wt, path: root });
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: `${root} contains the project at ${wt}` });
    });

    test("resolves symlinks to the real folder", async () => {
      const link = join(root, "notes-link");
      await symlink(folder, link);

      const res = await post("/api/external-folders/add", { wt, path: link });

      expect(await res.json()).toEqual({ root: folder });
    });

    test("rejects missing paths and files", async () => {
      expect(
        (await post("/api/external-folders/add", { wt, path: join(root, "nope") })).status,
      ).toBe(404);
      expect(
        (await post("/api/external-folders/add", { wt, path: join(folder, "a.md") })).status,
      ).toBe(400);
    });
  });

  test("POST /api/external-folders/remove closes the folder", async () => {
    await post("/api/external-folders/add", { wt, path: folder });

    const res = await post("/api/external-folders/remove", { wt, path: folder });

    expect(await res.json()).toEqual({ removed: true });
    expect(resources.externalFoldersService.list()).toEqual([]);
  });

  test("GET /api/files lists a folder's root and subdirectories", async () => {
    await post("/api/external-folders/add", { wt, path: folder });

    const rootEntries = await (await get(filesUrl(folder))).json();
    const subEntries = await (await get(filesUrl(join(folder, "sub")))).json();

    expect(rootEntries.map((e: { name: string }) => e.name)).toEqual(["sub", "a.md"]);
    expect(subEntries).toEqual([
      { name: "b.md", path: join(folder, "sub", "b.md"), isDir: false, status: "normal" },
    ]);
  });

  test("file content and writes resolve inside a folder", async () => {
    await post("/api/external-folders/add", { wt, path: folder });
    const file = join(folder, "sub", "b.md");

    const write = await post("/api/file-write", { path: file, content: "new", nonce: "n1" });
    const read = await get(`/api/file-content?path=${encodeURIComponent(file)}`);

    expect(write.status).toBe(200);
    expect(await read.json()).toEqual({ content: "new" });
  });

  test("a write expecting what the file no longer holds is refused, leaving the file", async () => {
    await post("/api/external-folders/add", { wt, path: folder });
    const file = join(folder, "a.md");
    await writeFile(file, "changed meanwhile");

    const stale = await post("/api/file-write", {
      path: file,
      content: "merged",
      nonce: "n1",
      expectedContent: "a",
    });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "EDISKCHANGED" });
    expect(await Bun.file(file).text()).toBe("changed meanwhile");

    const current = await post("/api/file-write", {
      path: file,
      content: "merged",
      nonce: "n2",
      expectedContent: "changed meanwhile",
    });
    expect(current.status).toBe(200);
    expect(await Bun.file(file).text()).toBe("merged");
  });

  describe("GET /api/file-content?preview=1", () => {
    const contentUrl = (path: string, query: string) =>
      `/api/file-content?path=${encodeURIComponent(path)}&wt=${encodeURIComponent(wt)}${query}`;

    test("reads a file outside every tree without adding it to Others", async () => {
      const file = join(root, "lib.py");
      await writeFile(file, "def f(): ...");

      const preview = await get(contentUrl(file, "&preview=1"));

      expect(await preview.json()).toEqual({ content: "def f(): ..." });
      expect(resources.externalFilesService.listFiles()).toEqual([]);
      // Opening it in an editor adds it.
      await get(contentUrl(file, ""));
      expect(resources.externalFilesService.listFiles().map((e) => e.path)).toEqual([file]);
    });

    test("reads worktree files and reports missing ones as deleted", async () => {
      await writeFile(join(wt, "src", "a.ts"), "a");

      const read = await get(contentUrl(join(wt, "src", "a.ts"), "&preview=1"));
      const missing = await get(contentUrl(join(root, "nope.py"), "&preview=1"));

      expect(await read.json()).toEqual({ content: "a" });
      expect(missing.status).toBe(404);
      expect(await missing.json()).toMatchObject({ code: "ENOENT" });
    });

    test("opening a file outside every tree reports it missing only for a known worktree", async () => {
      const path = encodeURIComponent(join(root, "gone.py"));

      const known = await get(contentUrl(join(root, "gone.py"), ""));
      expect(known.status).toBe(404);
      expect(await known.json()).toMatchObject({ code: "ENOENT" });

      const unknown = await get(`/api/file-content?path=${path}&wt=%2Fnot-subscribed`);
      expect(unknown.status).toBe(404);
      expect(await unknown.json()).not.toHaveProperty("code");
    });

    test("needs a known worktree for a file outside every tree", async () => {
      const file = join(root, "lib.py");
      await writeFile(file, "x");

      const read = await get(`/api/file-content?path=${encodeURIComponent(file)}&preview=1`);

      expect(read.status).toBe(404);
    });
  });

  describe("GET /api/file-raw", () => {
    const rawUrl = (path: string) =>
      `/api/file-raw?path=${encodeURIComponent(path)}&wt=${encodeURIComponent(wt)}`;

    test("serves only files the worktree lists, and adds none to Others", async () => {
      const file = join(root, "photo.png");
      await writeFile(file, "png");

      expect((await get(rawUrl(file))).status).toBe(404);
      expect(resources.externalFilesService.listFiles()).toEqual([]);

      // A file in an Others folder is the worktree's.
      await post("/api/external-folders/add", { wt, path: folder });
      expect((await get(rawUrl(join(folder, "a.md")))).status).toBe(200);
    });

    test("loads the media viewer's file from outside every tree", async () => {
      const file = join(root, "clip.mp4");
      await writeFile(file, "mp4");
      const query = `path=${encodeURIComponent(file)}&wt=${encodeURIComponent(wt)}`;

      // The viewer's frame adds the file to Others, then its <video> loads it.
      const frame = await get(`/api/media-frame?${query}`);
      expect(frame.status).toBe(200);
      expect(await frame.text()).toContain(`src="/api/file-raw?${query}"`);
      expect((await get(`/api/file-raw?${query}`)).status).toBe(200);
      const range = new Request(`http://localhost/api/file-raw?${query}`, {
        headers: { Range: "bytes=0-1" },
      });
      expect((await handleRequest(range, ctx)).status).toBe(206);
    });

    test("the media viewer's frame adds no file it would not show", async () => {
      const file = join(root, "notes.txt");
      await writeFile(file, "x");
      const query = `path=${encodeURIComponent(file)}&wt=${encodeURIComponent(wt)}`;

      expect((await get(`/api/media-frame?${query}`)).status).toBe(400);
      expect(resources.externalFilesService.listFiles()).toEqual([]);
    });
  });

  describe("file operations", () => {
    beforeEach(async () => {
      await post("/api/external-folders/add", { wt, path: folder });
    });

    test("create and undo act on the folder and report absolute paths", async () => {
      const created = await post("/api/files/create-file", { wt, dir: folder, name: "c.md" });
      expect(await created.json()).toEqual({ path: join(folder, "c.md") });
      expect(existsSync(join(folder, "c.md"))).toBe(true);

      const undone = await post("/api/files/undo", { wt });

      expect(await undone.json()).toEqual({
        result: { type: "delete", path: join(folder, "c.md") },
      });
      expect(existsSync(join(folder, "c.md"))).toBe(false);
    });

    test("undo follows operations across the worktree and its folders", async () => {
      await post("/api/files/create-file", { wt, dir: folder, name: "c.md" });
      await post("/api/files/create-file", { wt, dir: "src", name: "d.ts" });

      const undone = await post("/api/files/undo", { wt });

      expect(await undone.json()).toEqual({ result: { type: "delete", path: "src/d.ts" } });
      expect(existsSync(join(folder, "c.md"))).toBe(true);
    });

    test("rejects moving a file from a folder into the worktree", async () => {
      const res = await post("/api/files/move", {
        wt,
        srcPath: join(folder, "a.md"),
        destDir: join(wt, "src"),
      });

      expect(res.status).toBe(400);
      expect(existsSync(join(folder, "a.md"))).toBe(true);
    });
  });

  describe("POST /api/open with a folder", () => {
    test("sends the folder to the window whose terminal asked", async () => {
      const windowId = "4a1b2c3d-0000-4000-8000-000000000001";
      const res = await post("/api/open", { filePath: folder, windowId });

      expect(res.status).toBe(200);
      expect(sent).toEqual([{ windowId, msg: { type: "open_folder", data: { path: folder } } }]);
    });

    test("falls back to the focused window without a window id", async () => {
      await post("/api/open", { filePath: folder });

      expect(sent).toEqual([
        { windowId: null, msg: { type: "open_folder", data: { path: folder } } },
      ]);
    });

    test("reports when no window is open", async () => {
      windowConnected = false;

      const res = await post("/api/open", { filePath: folder });

      expect(res.status).toBe(503);
    });
  });

  describe("POST /api/open with a file", () => {
    test("sends a file outside every project to the window in use", async () => {
      const file = join(folder, "a.md");

      const res = await post("/api/open", { filePath: file });

      expect(res.status).toBe(200);
      expect(sent).toEqual([
        { windowId: null, msg: { type: "open_file", data: { filePath: file } } },
      ]);
    });

    test("sends a project file to the window whose terminal asked", async () => {
      const file = join(wt, "src", "index.ts");
      await writeFile(file, "");
      const windowId = "4a1b2c3d-0000-4000-8000-000000000002";

      await post("/api/open", { filePath: file, windowId });

      expect(sent).toEqual([{ windowId, msg: { type: "open_file", data: { filePath: file } } }]);
    });

    test("resolves symlinks to the real file", async () => {
      const link = join(root, "link.md");
      await symlink(join(folder, "a.md"), link);

      await post("/api/open", { filePath: link });

      expect(sent).toEqual([
        { windowId: null, msg: { type: "open_file", data: { filePath: join(folder, "a.md") } } },
      ]);
    });

    test("ignores the worktree older CLIs send with a file", async () => {
      const file = join(folder, "a.md");

      const res = await post("/api/open", { filePath: file, wtPath: wt });

      expect(res.status).toBe(200);
      expect(sent).toEqual([
        { windowId: null, msg: { type: "open_file", data: { filePath: file } } },
      ]);
    });

    test("refuses pipes and devices", async () => {
      const fifo = join(root, "pipe");
      await Bun.spawn(["mkfifo", fifo]).exited;

      const res = await post("/api/open", { filePath: fifo });

      expect(res.status).toBe(400);
      expect(sent).toEqual([]);
    });

    test("reports missing files and when no window is open", async () => {
      const missing = await post("/api/open", { filePath: join(root, "nope.md") });
      windowConnected = false;
      const noWindow = await post("/api/open", { filePath: join(folder, "a.md") });

      expect(missing.status).toBe(404);
      expect(noWindow.status).toBe(503);
      expect(sent).toHaveLength(1);
    });
  });

  test("GET /api/path-info reports directories, sizes and modification times", async () => {
    const dir = await (await get(`/api/path-info?path=${encodeURIComponent(folder)}`)).json();
    const file = await (
      await get(`/api/path-info?path=${encodeURIComponent(join(folder, "a.md"))}`)
    ).json();
    const missing = await get(`/api/path-info?path=${encodeURIComponent(join(root, "nope"))}`);

    expect(dir).toMatchObject({ path: folder, isDir: true });
    expect(file).toMatchObject({ path: join(folder, "a.md"), isDir: false });
    expect(file.size).toBe(Bun.file(join(folder, "a.md")).size);
    expect(file.mtimeMs).toBeGreaterThan(0);
    expect(missing.status).toBe(404);
  });

  function filesUrl(dir: string): string {
    return `/api/files?wt=${encodeURIComponent(wt)}&dir=${encodeURIComponent(dir)}`;
  }

  function get(path: string): Promise<Response> {
    return handleRequest(new Request(`http://localhost${path}`), ctx);
  }

  function post(path: string, body: unknown): Promise<Response> {
    return handleRequest(
      new Request(`http://localhost${path}`, { method: "POST", body: JSON.stringify(body) }),
      ctx,
    );
  }
});
