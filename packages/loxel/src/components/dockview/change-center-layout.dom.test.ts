import { expect, mock, test } from "bun:test";

import { localRef } from "@/api/local-server";

const stored = new Map<string, string>();
const originalClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...originalClient,
  getStore: async () => null,
  putStore: async (key: string, value: string) => void stored.set(key, value),
}));

const { changeCenterLayout } = await import("./change-center-layout");
const { layoutKeyOf } = await import("@/store/active-worktree");

test("a group made in a layout not shown is saved with an id of Loxel's", async () => {
  await changeCenterLayout(layoutKeyOf(localRef("/repo/hidden")), (api) => {
    api.addPanel({ id: "a", component: "p" });
    api.addPanel({ id: "b", component: "p", position: { direction: "right" } });
  });
  const [layout = ""] = stored.values();
  const root = JSON.parse(layout).data.grid.root as { data: { data: { id: string } }[] };
  const ids = root.data.map(({ data }) => data.id);
  expect(ids).toHaveLength(2);
  expect(ids.every((id) => /^g[0-9a-f]{4}$/.test(id))).toBe(true);
});
