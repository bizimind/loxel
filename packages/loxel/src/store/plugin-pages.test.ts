import { beforeEach, describe, expect, test } from "bun:test";

import { toServerId, worktreeRef } from "@/api/worktree-ref";
import { testPlugin } from "@/test/plugins";

import {
  attachPluginPage,
  setPluginPageShown,
  unloadPluginPage,
  closePluginPages,
  detachPluginPage,
  usePluginPages,
} from "./plugin-pages";
import { usePluginsStore } from "./plugins";

const worktree = worktreeRef(toServerId("server"), "/wt");
const page = { key: "wt|main", panel: "plugin:demo/main", worktree, input: null } as const;
const slot = () => ({ element: document.createElement("div"), panelId: "plugin-demo/main" });
const pages = () => usePluginPages.getState().pages;

beforeEach(() => {
  usePluginPages.setState({ pages: {} });
  usePluginsStore.setState({ on: true, plugins: [testPlugin()] });
});

describe("plugin pages", () => {
  test("a page outlives its slot, and the next slot shows the same one", () => {
    const first = slot();
    attachPluginPage(page, first);
    detachPluginPage(page.key, first.element);
    expect(pages()[page.key]).toMatchObject({ slot: null });

    const second = slot();
    attachPluginPage({ ...page, input: { number: 2 } }, second);
    expect(Object.keys(pages())).toEqual([page.key]);
    expect(pages()[page.key]).toMatchObject({ slot: second, input: { number: 2 } });
  });

  test("a slot that goes after the next one came leaves the page shown", () => {
    const [old, next] = [slot(), slot()];
    attachPluginPage(page, old);
    attachPluginPage(page, next);
    detachPluginPage(page.key, old.element);
    expect(pages()[page.key]?.slot).toBe(next);
  });

  test.each([
    ["is disabled", { on: true, plugins: [testPlugin({ status: "disabled" })] }],
    ["breaks", { on: true, plugins: [testPlugin({ status: "broken" })] }],
    ["is removed", { on: true, plugins: [] }],
    ["stops because plugins are off", { on: false, plugins: [testPlugin()] }],
  ] as const)("unloads when its plugin %s", (_case, state) => {
    attachPluginPage(page, slot());
    usePluginsStore.setState({ on: state.on, plugins: [...state.plugins] });
    expect(pages()).toEqual({});
  });

  test("closes only the pages picked", () => {
    attachPluginPage(page, slot());
    attachPluginPage({ ...page, key: "other" }, slot());
    closePluginPages(({ key }) => key === page.key);
    expect(Object.keys(pages())).toEqual(["other"]);
  });

  test("loads when first shown, and again after it was unloaded while hidden", () => {
    attachPluginPage(page, slot());
    expect(pages()[page.key]?.loaded).toBe(false);
    setPluginPageShown(page.key, true);
    expect(pages()[page.key]).toMatchObject({ loaded: true, hiddenSince: null });

    unloadPluginPage(page.key);
    expect(pages()[page.key]?.loaded).toBe(true);
    setPluginPageShown(page.key, false);
    unloadPluginPage(page.key);
    expect(pages()[page.key]?.loaded).toBe(false);
    setPluginPageShown(page.key, true);
    expect(pages()[page.key]).toMatchObject({ loaded: true, hiddenSince: null });
  });
});
