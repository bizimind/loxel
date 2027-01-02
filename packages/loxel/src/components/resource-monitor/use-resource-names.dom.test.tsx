import { expect, test } from "bun:test";

import { renderHook } from "@testing-library/react";

import { localServerId } from "@/api/local-server";
import { useProjectStore } from "@/store/projects";

import { useResourceNames } from "./use-resource-names";

test("knows the root checkout of a regular repo besides its worktrees, but not a bare one's", () => {
  const worktree = (path: string) => ({
    ...{ path, branch: "x", commit: "", isMain: false, createdAt: null },
  });
  const project = (id: string, isBare: boolean) => ({
    ...{ id, name: id, path: `/${id}`, isBare, server: localServerId() },
    ...{
      addedAt: "",
      lastOpenedAt: "",
      worktreesDir: null,
      worktreeMetadata: false,
      worktrees: [worktree(`/${id}/.worktrees/a`)],
    },
  });
  const before = useProjectStore.getState();
  useProjectStore.setState({ projects: [project("regular", false), project("bare", true)] });
  const { result } = renderHook(() => useResourceNames());
  expect(result.current.worktrees).toEqual([
    "/regular",
    "/regular/.worktrees/a",
    "/bare/.worktrees/a",
  ]);
  expect(result.current.worktree("/regular")?.label).toBe("regular");
  useProjectStore.setState(before, true);
});
