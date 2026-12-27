import { describe, expect, test } from "bun:test";

import { DockviewComponent, type SerializedDockview } from "dockview-react";

import { detachedGroups, gridGroups, newGroupId, withGroupIds } from "./group-ids";

const GROUP_ID = /^g[0-9a-f]{4}$/;

function createDockview(groupIdGenerator?: () => string): DockviewComponent {
  const dockview = new DockviewComponent(document.createElement("div"), {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    ...(groupIdGenerator && { groupIdGenerator }),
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

const groupIds = (layout: SerializedDockview) =>
  [...gridGroups(layout.grid.root), ...detachedGroups(layout)].map(({ id }) => id);

/** The layout with its groups named by their place, to compare all but their ids. */
function withoutIds(layout: SerializedDockview): unknown {
  let json = JSON.stringify(layout);
  groupIds(layout).forEach((id, index) => {
    json = json.replaceAll(`"id":"${id}"`, `"id":"#${index}"`);
    json = json.replaceAll(`"activeGroup":"${id}"`, `"activeGroup":"#${index}"`);
  });
  return JSON.parse(json);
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
    restored.fromJSON(withGroupIds(saved, "/repo"));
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

describe("withGroupIds", () => {
  test("changes only the group ids of a layout saved with dockview's numbers", () => {
    const old = createDockview();
    addGroups(old);
    const saved = old.toJSON();
    old.dispose();
    expect(groupIds(saved).toSorted()).toEqual(["1", "2", "3", "4"]);

    const converted = withGroupIds(saved, "/repo");
    const ids = groupIds(converted);
    expect(new Set(ids).size).toBe(4);
    expect(ids.every((id) => GROUP_ID.test(id))).toBe(true);
    expect(withoutIds(converted)).toEqual(withoutIds(saved));

    const dockview = createDockview(newGroupId);
    dockview.fromJSON(converted);
    expect(dockview.activeGroup?.id).toBe(converted.activeGroup);
    expect(withoutIds(dockview.toJSON())).toEqual(withoutIds(saved));
    dockview.dispose();
  });

  const leaf = (id: string) => ({ type: "leaf", data: { id, views: [] } });
  const layout = (ids: string[], rest: object = {}) =>
    ({
      grid: { root: { type: "branch", data: ids.map(leaf) } },
      panels: {},
      ...rest,
    }) as unknown as SerializedDockview;

  test("gives the same ids each time, and others to another layout", () => {
    const saved = layout(["1", "2"]);
    expect(withGroupIds(saved, "/repo")).toEqual(withGroupIds(saved, "/repo"));
    expect(groupIds(withGroupIds(saved, "/repo"))).not.toEqual(
      groupIds(withGroupIds(saved, "/other")),
    );
  });

  test("keeps the ids already converted, and avoids them", () => {
    const [first = ""] = groupIds(withGroupIds(layout(["1"]), "/repo"));
    const [kept, moved] = groupIds(withGroupIds(layout([first, "1"]), "/repo"));
    expect(kept).toBe(first);
    expect(moved).toMatch(GROUP_ID);
    expect(moved).not.toBe(first);
    const converted = layout([first]);
    expect(withGroupIds(converted, "/repo")).toBe(converted);
  });

  test("renames the groups of floating and popout windows, and the one a popout came from", () => {
    const saved = layout(["1"], {
      activeGroup: "3",
      floatingGroups: [{ grid: { root: { type: "branch", data: [leaf("2"), leaf("3")] } } }],
      popoutGroups: [{ data: { id: "4", views: [] }, gridReferenceGroup: "1", position: null }],
    });
    const converted = withGroupIds(saved, "/repo");
    const [grid, , active] = groupIds(converted);
    expect(groupIds(converted)).toHaveLength(4);
    expect(groupIds(converted).every((id) => GROUP_ID.test(id))).toBe(true);
    expect(converted.activeGroup).toBe(active!);
    expect(converted.popoutGroups?.[0]?.gridReferenceGroup).toBe(grid!);
    expect(groupIds(saved)).toEqual(["1", "2", "3", "4"]);
  });
});
