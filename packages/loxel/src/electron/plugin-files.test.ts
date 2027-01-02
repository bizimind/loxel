import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  MAX_MANIFEST_BYTES,
  MAX_PAGE_FILE_BYTES,
  readManifestText,
  readPageFile,
} from "./plugin-files";

let root: string;
beforeEach(() => {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "loxel-plugin-files-")));
  root = path.join(base, "plugin");
  mkdirSync(path.join(root, "folder"), { recursive: true });
  writeFileSync(path.join(base, "outside.txt"), "outside");
  writeFileSync(path.join(root, "real.txt"), "inside");
  symlinkSync("real.txt", path.join(root, "link-inside"));
  symlinkSync(path.join(base, "outside.txt"), path.join(root, "link-outside"));
  symlinkSync("/dev/zero", path.join(root, "endless"));
  Bun.spawnSync(["mkfifo", path.join(root, "pipe")]);
  return () => rmSync(base, { recursive: true, force: true });
});

describe.each([
  ["the manifest", async (name: string) => readManifestText(root, name), MAX_MANIFEST_BYTES],
  [
    "a page's file",
    async (name: string) => new TextDecoder().decode((await readPageFile(root, name)).body),
    MAX_PAGE_FILE_BYTES,
  ],
] as const)("%s", (_what, read, maxBytes) => {
  test("is read, also through a link that stays inside", async () => {
    expect(await read("real.txt")).toBe("inside");
    expect(await read("link-inside")).toBe("inside");
  });

  test.each(["link-outside", "endless", "pipe", "folder", "missing", "../outside.txt"])(
    "is refused when it is %s, without waiting",
    async (name) => {
      expect(read(name)).rejects.toThrow();
    },
  );

  test("is refused when it is too large", async () => {
    writeFileSync(path.join(root, "large"), new Uint8Array(maxBytes + 1));
    expect(read("large")).rejects.toThrow("larger than");
  });
});

test("every page file is read when many are asked for at once", async () => {
  const files = await Promise.all(Array.from({ length: 20 }, () => readPageFile(root, "real.txt")));
  expect(files).toHaveLength(20);
});

test("refused files don't hold up later ones", async () => {
  await Promise.allSettled(Array.from({ length: 20 }, () => readPageFile(root, "pipe")));
  expect((await readPageFile(root, "real.txt")).file).toBe(path.join(root, "real.txt"));
});
