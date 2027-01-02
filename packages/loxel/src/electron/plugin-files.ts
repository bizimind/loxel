/**
 * Reading a plugin's own folder. Its files are untrusted: one can be a link to somewhere else, a
 * device that never ends, or a pipe that never answers.
 */
import {
  type Stats,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { open, realpath } from "node:fs/promises";
import path from "node:path";

export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_PAGE_FILE_BYTES = 10 * 1024 * 1024;
/** How many files of all plugins' pages are read at once. */
const MAX_READS = 4;

/** Opening a pipe this way doesn't wait for its other end. */
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NONBLOCK;

/** `relative` in `root` with links followed. Throws if that is outside it. */
function inside(root: string, file: string): string {
  if (!file.startsWith(root + path.sep)) throw new Error("The file is outside the plugin's folder");
  return file;
}

function check(info: Stats, maxBytes: number): void {
  if (!info.isFile()) throw new Error("Not a regular file");
  if (info.size > maxBytes) throw new Error(`The file is larger than ${maxBytes / 1024} KB`);
}

/** Read the manifest at once. Main needs it before it lets a page attach. */
export function readManifestText(folder: string, name: string): string {
  const root = realpathSync(folder);
  const handle = openSync(inside(root, realpathSync(path.join(root, name))), OPEN_FLAGS);
  try {
    check(fstatSync(handle), MAX_MANIFEST_BYTES);
    return readFileSync(handle, "utf8");
  } finally {
    closeSync(handle);
  }
}

let reads = 0;
const waiting: (() => void)[] = [];

/** Read a file for a page. `root` is the folder's real path. */
export async function readPageFile(
  root: string,
  relative: string,
): Promise<{ file: string; body: Uint8Array<ArrayBuffer> }> {
  if (reads >= MAX_READS) {
    await new Promise<void>((resolve) => {
      waiting.push(resolve);
    });
  }
  reads++;
  try {
    const file = inside(root, await realpath(path.join(root, relative)));
    const handle = await open(file, OPEN_FLAGS);
    try {
      check(await handle.stat(), MAX_PAGE_FILE_BYTES);
      return { file, body: new Uint8Array(await handle.readFile()) };
    } finally {
      await handle.close();
    }
  } finally {
    reads--;
    waiting.shift()?.();
  }
}
