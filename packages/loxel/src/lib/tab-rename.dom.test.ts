import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { type DockviewApi, DockviewComponent } from "dockview-react";

import { HOME_LAYOUT_KEY } from "@/store/active-worktree";
import { setCenterApi } from "@/store/tools-bar";

import { panelHoldingFocus } from "./focus-targets";
import { canRenameActiveTab, registerTabRename } from "./tab-rename";

let dockview: DockviewComponent;
let api: DockviewApi;
let unregister: () => void;

/** A control in a panel's content, which is laid outside its group (panel-content-layer.tsx). */
function controlIn(panelId: string): HTMLElement {
  const host = document.createElement("div");
  host.dataset.panelOwner = panelId;
  host.dataset.focusArea = "center";
  const control = document.createElement("button");
  host.append(control);
  document.body.append(host);
  return control;
}

beforeEach(() => {
  const root = document.createElement("div");
  document.body.append(root);
  dockview = new DockviewComponent(root, {
    createComponent: () => ({ element: document.createElement("div"), init() {} }),
  });
  dockview.layout(1000, 500);
  api = dockview.api;
  setCenterApi(api, HOME_LAYOUT_KEY);
  api.addPanel({ id: "page", component: "c" });
  api.addPanel({ id: "note", component: "c", position: { direction: "right" } });
  unregister = registerTabRename("note", () => {});
});

afterEach(() => {
  unregister();
  setCenterApi(null);
  dockview.dispose();
  document.body.replaceChildren();
});

describe("renaming the active tab from the keyboard", () => {
  test("works from inside the tab's own panel", () => {
    controlIn("note").focus();
    expect(panelHoldingFocus(api)?.id).toBe("note");
    expect(canRenameActiveTab()).toBe(true);
  });

  test("works with focus nowhere in particular", () => {
    expect(panelHoldingFocus(api)).toBeUndefined();
    expect(canRenameActiveTab()).toBe(true);
  });

  test("is left to a panel of another group that holds focus", () => {
    controlIn("page").focus();
    expect(api.activePanel?.id).toBe("note");
    expect(canRenameActiveTab()).toBe(false);
  });
});
