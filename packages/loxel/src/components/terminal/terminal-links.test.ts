import { describe, expect, test } from "bun:test";

import { buildFileIndex } from "./file-link-provider";
import { findLinkAt } from "./terminal-links";

const index = buildFileIndex(["src/main.ts", "README.md"]);
const found = (text: string, at: string) => {
  const link = findLinkAt(text, text.indexOf(at), index);
  if (!link) return null;
  return "url" in link ? link.url : [link.file.text, link.file.relativePath];
};

describe("findLinkAt", () => {
  test("addresses, without the punctuation around them", () => {
    expect(found("see https://a.test/x?y=1.", "a.test")).toBe("https://a.test/x?y=1");
    expect(found("(http://b.test/z)", "b.test")).toBe("http://b.test/z");
    expect(found("see https://a.test/x", "see")).toBeNull();
  });

  test("paths, and bare names only when the worktree has them", () => {
    expect(found("at ./src/a.ts:3:4, then", "src")).toEqual(["./src/a.ts:3:4", undefined]);
    expect(found("edit README.md now", "README")).toEqual(["README.md", "README.md"]);
    expect(found("edit main.ts:12", "main")).toEqual(["main.ts:12", "src/main.ts"]);
    expect(found("edit missing.ts", "missing")).toBeNull();
  });

  test("nothing past the end of the text", () => {
    expect(findLinkAt("https://a.test", -1, index)).toBeNull();
  });
});
