import { describe, expect, test } from "bun:test";

import { DockviewComponent } from "dockview-react";

import { newGroupId } from "./group-ids";

const GROUP_ID = /^g[0-9a-f]{4}$/;

function createDockview(groupIdGenerator: () => string): DockviewComponent {
  const dockview = new DockviewComponent(document.createElement("div"), {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    groupIdGenerator,
  });
  dockview.layout(1000, 800);
  return dockview;
}

/** Two groups side by side, the right one stacked over a third, and a fourth floating. */
function addGroups(dockview: DockviewComponent): void {
  dockview.addPanel({ id: "a", component: "p" });
  dockview.addPanel({ id: "b", component: "p", position: { direction: "right" } });
  dockview.addPanel({
    id: "c",
    component: "p",
    position: { referencePanel: "b", direction: "below" },
  });
  dockview.addPanel({ id: "d", component: "p", floating: true });
  dockview.addPanel({ id: "a2", component: "p", position: { referencePanel: "a" } });
}

describe("newGroupId", () => {
  test("names every group dockview makes, which keeps its id as tabs move and layouts reload", () => {
    const dockview = createDockview(newGroupId);
    addGroups(dockview);
    const ids = dockview.groups.map(({ id }) => id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    expect(ids.every((id) => GROUP_ID.test(id))).toBe(true);

    // Dragged to an edge, one of two tabs gets a group of its own.
    const [a, b] = [dockview.getGroupPanel("a")!, dockview.getGroupPanel("b")!];
    a.api.moveTo({ group: b.group, position: "right" });
    expect(dockview.groups).toHaveLength(5);
    expect(dockview.groups.every(({ id }) => GROUP_ID.test(id))).toBe(true);
    expect(dockview.groups.map(({ id }) => id)).toEqual(expect.arrayContaining(ids));

    const saved = dockview.toJSON();
    const restored = createDockview(newGroupId);
    restored.fromJSON(saved);
    expect(restored.toJSON()).toEqual(saved);
    restored.dispose();
    dockview.dispose();
  });

  test("is asked again for an id in use", () => {
    const drawn = ["g0001", "g0001", "g0002"];
    const dockview = createDockview(() => drawn.shift()!);
    dockview.addPanel({ id: "a", component: "p" });
    dockview.addPanel({ id: "b", component: "p", position: { direction: "right" } });
    expect(dockview.groups.map(({ id }) => id)).toEqual(["g0001", "g0002"]);
    dockview.dispose();
  });
});
