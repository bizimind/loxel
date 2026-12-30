import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { type DockviewApi, DockviewComponent, type IDockviewPanel } from "dockview-react";

import { animateLayoutChanges } from "./layout-change-animation";

let dockview: DockviewComponent;
let api: DockviewApi;
let stop: () => void;

/** Ends the animations running, as time would: no test here waits for any. */
let finishAll: () => Promise<void>;
/** Whether boxes change between two measurements: the test DOM has no layout of its own. */
let boxesMove = true;

beforeEach(() => {
  const running = new Set<() => void>();
  spyOn(Element.prototype, "animate").mockImplementation(() => {
    const { promise, resolve } = Promise.withResolvers<void>();
    running.add(resolve);
    return { finished: promise, cancel: resolve } as unknown as Animation;
  });
  finishAll = async () => {
    for (const finish of running) finish();
    running.clear();
    await settled();
  };
  boxesMove = true;
  let measured = 0;
  spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(boxesMove ? ++measured : 1, 0, 100, 100),
  );

  const root = document.createElement("div");
  root.className = "card-dockview";
  document.body.append(root);
  dockview = new DockviewComponent(root, {
    createComponent: () => ({ element: document.createElement("div"), init() {} }),
  });
  dockview.layout(1000, 500);
  api = dockview.api;
});

afterEach(() => {
  stop();
  dockview.dispose();
  document.body.replaceChildren();
  mock.restore();
});

/** The queued microtasks: a change animates in one, and a run that finished cleans up in others. */
async function settled(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/** Marked elements of the layout itself: a flying tab's copy carries its ancestors' marks. */
const marked = (attr: string) =>
  [...document.querySelectorAll(`[${attr}]`)].filter((e) => !e.closest(".moving-tab-layer")).length;
const flyingTabs = () => document.querySelectorAll(".moving-tab-layer").length;

/** What a run marks or adds while it animates, none of which may outlive it. */
const leftovers = () => ({
  flyingTabs: flyingTabs(),
  hiddenTabs: marked("data-tab-landing"),
  liftedGroups: marked("data-panel-arriving"),
  moving: document.documentElement.hasAttribute("data-panel-moving"),
});
const NOTHING = { flyingTabs: 0, hiddenTabs: 0, liftedGroups: 0, moving: false };

/** Panels a and b side by side, with a's tab sharing its group with c's. */
function split(): { a: IDockviewPanel; b: IDockviewPanel; c: IDockviewPanel } {
  const a = api.addPanel({ id: "a", component: "c" });
  const c = api.addPanel({ id: "c", component: "c" });
  const b = api.addPanel({ id: "b", component: "c", position: { direction: "right" } });
  stop = animateLayoutChanges(api);
  return { a, b, c };
}

describe("animateLayoutChanges", () => {
  test("a moved tab flies until its run ends, and leaves nothing behind", async () => {
    const { a, b } = split();
    a.api.moveTo({ group: b.group, position: "center" });
    await settled();
    expect(leftovers()).toEqual({ flyingTabs: 1, hiddenTabs: 1, liftedGroups: 1, moving: true });

    await finishAll();
    expect(leftovers()).toEqual(NOTHING);
  });

  test("moves made while the last still animates replace it, leaving nothing behind", async () => {
    const { a, b, c } = split();
    for (const target of [b, c, b, c]) {
      a.api.moveTo({ group: target.group, position: "center" });
      await settled();
      expect(flyingTabs()).toBe(1);
    }

    await finishAll();
    expect(leftovers()).toEqual(NOTHING);
  });

  test("changes made together animate as one, leaving nothing behind", async () => {
    const { a, b } = split();
    b.api.maximize();
    await settled();
    await finishAll();

    api.exitMaximizedGroup();
    a.api.moveTo({ group: b.group, position: "center" });
    await settled();
    expect(flyingTabs()).toBe(1);

    await finishAll();
    expect(leftovers()).toEqual(NOTHING);
  });

  test("a change that moves nothing marks nothing", async () => {
    const { a, b } = split();
    boxesMove = false;
    a.api.moveTo({ group: b.group, position: "center" });
    await settled();

    expect(leftovers()).toEqual(NOTHING);
  });
});
