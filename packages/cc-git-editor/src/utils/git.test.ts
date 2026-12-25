import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { pathAfterSelf } from "./git.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cc-git-editor-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A directory holding its own `git` file. */
function gitDir(name: string): string {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "git"), name);
  return dir;
}

test("skips a shim ahead of the wrapper as well as the wrapper", () => {
  const [shim, wrapper, real] = [gitDir("shim"), gitDir("wrapper"), gitDir("real")];
  const path = [shim, wrapper, real].join(delimiter);
  expect(pathAfterSelf(path, join(wrapper, "git"))).toBe(real);
});

test("skips every directory that links to the wrapper", () => {
  const [wrapper, real] = [gitDir("wrapper"), gitDir("real")];
  const linked = join(root, "linked");
  mkdirSync(linked);
  symlinkSync(join(wrapper, "git"), join(linked, "git"));
  const path = [wrapper, linked, real].join(delimiter);
  expect(pathAfterSelf(path, join(wrapper, "git"))).toBe(real);
});

test("finds a git between two entries for the wrapper", () => {
  const [wrapper, real] = [gitDir("wrapper"), gitDir("real")];
  const path = [wrapper, real, wrapper].join(delimiter);
  expect(pathAfterSelf(path, join(wrapper, "git"))).toBe(real);
});

test("keeps all of PATH when the wrapper is not on it", () => {
  const [wrapper, real] = [gitDir("wrapper"), gitDir("real")];
  const path = [join(root, "missing"), real].join(delimiter);
  expect(pathAfterSelf(path, join(wrapper, "git"))).toBe(path);
});
