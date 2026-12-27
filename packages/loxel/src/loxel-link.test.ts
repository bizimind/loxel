import { describe, expect, test } from "bun:test";

import { formatLoxelLink, parseLoxelLink } from "./loxel-link";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const WORKTREE = `loxel://open/worktree/${ID}`;

describe("links to a worktree or tab", () => {
  test("name a worktree", () => {
    expect(parseLoxelLink(WORKTREE)).toEqual({ worktreeId: ID, tabId: null });
    expect(formatLoxelLink({ worktreeId: ID, tabId: null })).toBe(WORKTREE);
  });

  test.each(["terminal-1", "editor-/repo/a b/ünï?#%.md", "diff"])("name tab %p", (tabId) => {
    const url = formatLoxelLink({ worktreeId: ID, tabId });
    expect(parseLoxelLink(url)).toEqual({ worktreeId: ID, tabId });
    // As a page's `href` gives it.
    expect(parseLoxelLink(new URL(url).href)).toEqual({ worktreeId: ID, tabId });
  });

  test.each([
    "",
    "loxel:",
    "loxel://open",
    "loxel://open/worktree/",
    "loxel://open/worktree/feat-x",
    `loxel://HEAD/worktree/${ID}`,
    `loxel://run/worktree/${ID}`,
    `loxel://user@open/worktree/${ID}`,
    `loxel:open/worktree/${ID}`,
    `https://open/worktree/${ID}`,
    `${WORKTREE}/`,
    `${WORKTREE}?tab=x`,
    `${WORKTREE}#x`,
    `${WORKTREE}/tab`,
    `${WORKTREE}/tab/`,
    `${WORKTREE}/tab/a/b`,
    `${WORKTREE}/tab/a?run=1`,
    `${WORKTREE}/tab/%`,
    `${WORKTREE}/tab/%ff`,
    `${WORKTREE}/terminal/a`,
    `${WORKTREE}\n`,
    ` ${WORKTREE}`,
  ])("refuse %p", (url) => {
    expect(parseLoxelLink(url)).toBeNull();
  });
});
