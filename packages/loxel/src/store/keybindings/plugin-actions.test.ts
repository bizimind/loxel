import { beforeEach, expect, test } from "bun:test";

import { testPlugin } from "@/test/plugins";

import { usePluginsStore } from "../plugins";
import { allActions, getActionDef, isActionId } from "./action-registry";
import { parseBindingOverrides } from "./keybinding-store";
import { isActionEnabledHere } from "./pending-chord";

const ID = "plugin:demo/main";

beforeEach(() => usePluginsStore.setState({ on: true, plugins: [testPlugin()] }));

test("each plugin panel has an action, also while its plugin is disabled", () => {
  expect(getActionDef(ID)?.label).toBe("Demo: Main");
  usePluginsStore.setState({ plugins: [testPlugin({ status: "disabled" })] });
  expect(allActions().map((action) => action.id)).toContain(ID);
});

test("a shortcut for a plugin's panel is kept while its plugin is gone, and its key is free", () => {
  usePluginsStore.setState({ on: false, plugins: [] });
  expect(parseBindingOverrides("loxel", { [ID]: ["Cmd+Shift+Y"] })).toHaveProperty(ID);
  expect(allActions().map((action) => action.id)).not.toContain(ID);
  expect(isActionEnabledHere(ID)).toBe(false);
});

test("text that only looks like a plugin's action is no action", () => {
  expect(isActionId("plugin:demo")).toBe(false);
  expect(isActionId("plugin:../x/y")).toBe(false);
  expect(parseBindingOverrides("loxel", { "plugin:": ["Cmd+Shift+Y"] })).toEqual({});
});
