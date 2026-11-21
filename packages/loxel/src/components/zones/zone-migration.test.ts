import { describe, expect, test } from "bun:test";

import { ZONE_INITIAL_SIZES } from "@/store/panel-config";

import { zoneStateFromOuterLayout } from "./zone-migration";

function leaf(id: string, views: string[], size: number, activeView = views[0]) {
  return { type: "leaf", data: { id, views, activeView }, size };
}

/**
 * The outer layout as createDefaultLayout built it: the bottom zone below everything, then the
 * left and right zones beside the center in the row above it.
 */
function outerLayout({
  left = leaf("g-left", ["projectFiles", "changes"], 250, "changes"),
  right = leaf("g-right", ["comments"], 0),
  bottom = leaf("g-bottom", ["git", "logs"], 300, "logs"),
}: { left?: object; right?: object; bottom?: object } = {}) {
  return {
    grid: {
      orientation: "VERTICAL",
      width: 1600,
      height: 1000,
      root: {
        type: "branch",
        size: 1600,
        data: [
          {
            type: "branch",
            size: 700,
            data: [left, leaf("g-center", ["centerHost"], 1030), right],
          },
          bottom,
        ],
      },
    },
    panels: {},
    activeGroup: "g-center",
  };
}

describe("zoneStateFromOuterLayout", () => {
  test("takes each zone's panels, open panel and size from the groups around the center", () => {
    expect(zoneStateFromOuterLayout(outerLayout())).toEqual({
      left: { entries: ["projectFiles", "changes"], active: "changes", size: 250 },
      bottom: { entries: ["git", "logs"], active: "logs", size: 300 },
      // Collapsed: no open panel, and the initial size to open at.
      right: { entries: ["comments"], active: null, size: ZONE_INITIAL_SIZES.right },
    });
  });

  test("a hidden group is collapsed even with a size", () => {
    const state = zoneStateFromOuterLayout(
      outerLayout({ left: { ...leaf("g-left", ["projectFiles"], 250), visible: false } }),
    );
    expect(state?.left).toEqual({
      entries: ["projectFiles"],
      active: null,
      size: ZONE_INITIAL_SIZES.left,
    });
  });

  test("a layout whose root is the row: the bottom zone nested under the center", () => {
    const layout = {
      grid: {
        orientation: "HORIZONTAL",
        root: {
          type: "branch",
          size: 1000,
          data: [
            leaf("g-left", ["projectFiles"], 260),
            {
              type: "branch",
              size: 1100,
              data: [leaf("g-center", ["centerHost"], 700), leaf("g-bottom", ["git"], 280)],
            },
            leaf("g-right", ["comments"], 330),
          ],
        },
      },
      panels: {},
    };
    expect(zoneStateFromOuterLayout(layout)).toEqual({
      left: { entries: ["projectFiles"], active: "projectFiles", size: 260 },
      bottom: { entries: ["git"], active: "git", size: 280 },
      right: { entries: ["comments"], active: "comments", size: 330 },
    });
  });

  test("a zone with no group starts empty and collapsed", () => {
    const layout = {
      grid: {
        orientation: "HORIZONTAL",
        root: {
          type: "branch",
          size: 1000,
          data: [leaf("g-center", ["centerHost"], 1200), leaf("g-right", ["comments"], 300)],
        },
      },
      panels: {},
    };
    const state = zoneStateFromOuterLayout(layout);
    expect(state?.left).toEqual({ entries: [], active: null, size: ZONE_INITIAL_SIZES.left });
    expect(state?.bottom).toEqual({ entries: [], active: null, size: ZONE_INITIAL_SIZES.bottom });
  });

  test("is null for anything that isn't an outer layout", () => {
    expect(zoneStateFromOuterLayout(null)).toBeNull();
    expect(zoneStateFromOuterLayout({ grid: { root: "nope" } })).toBeNull();
    // A center layout: no centerHost panel.
    expect(
      zoneStateFromOuterLayout({
        grid: { orientation: "HORIZONTAL", root: leaf("g", ["terminal-1"], 800) },
        panels: {},
      }),
    ).toBeNull();
  });
});
