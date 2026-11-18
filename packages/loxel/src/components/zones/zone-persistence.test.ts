import { describe, expect, test } from "bun:test";

import {
  SIDEBAR_PANELS,
  TOOLBAR_APP_ITEMS,
  ZONE_INITIAL_SIZES,
  ZONE_MIN_SIZES,
} from "@/store/panel-config";

import {
  createDefaultZoneState,
  parseZoneState,
  zoneStateOf,
  zoneStoreFields,
  type ZoneState,
} from "./zone-persistence";

/** Every toolbar item: the panels, and the app-wide buttons. */
const ALL_PANELS = [...SIDEBAR_PANELS.map((def) => def.id), ...TOOLBAR_APP_ITEMS].toSorted();

function panelsOf(state: ZoneState) {
  return [...state.left.entries, ...state.bottom.entries, ...state.right.entries].toSorted();
}

describe("parseZoneState", () => {
  test("keeps a valid state as it is", () => {
    const state: ZoneState = {
      left: { entries: ["projectFiles", "changes", "comments"], active: "changes", size: 300 },
      bottom: { entries: ["git", "logs"], active: null, size: 250 },
      right: { entries: ["resourceMonitor", "notifications", "settings"], active: null, size: 400 },
    };
    expect(parseZoneState(state)).toEqual(state);
  });

  test("keeps the app-wide buttons where they were arranged, restores missing ones on the right, and takes Comments off it", () => {
    const state = parseZoneState({
      left: { entries: ["settings", "projectFiles", "changes"], active: null, size: 300 },
      bottom: { entries: ["git", "logs", "notifications"], active: null, size: 250 },
      right: { entries: ["comments"], active: null, size: 300 },
    });
    // Comments is the worktree's, so not on the right, the app-wide side: back in its default zone
    expect(state?.left.entries).toEqual(["settings", "projectFiles", "changes", "comments"]);
    // Not allowed at the bottom: back at the right toolbar's end
    expect(state?.bottom.entries).toEqual(["git", "logs"]);
    expect(state?.right.entries).toEqual(["resourceMonitor", "notifications"]);
  });

  test("drops unknown and duplicated panels and adds missing ones to their default zone", () => {
    const state = parseZoneState({
      left: { entries: ["projectFiles", "nope", "projectFiles", 7], active: null, size: 300 },
      bottom: { entries: ["git", "projectFiles"], active: "git", size: 250 },
      right: { entries: [], active: null, size: 300 },
    });
    // The stored places come first; a missing panel is added after them.
    expect(state?.left.entries[0]).toBe("projectFiles");
    expect(state?.bottom.entries[0]).toBe("git");
    expect(state?.bottom.entries).not.toContain("projectFiles");
    // Every panel is in exactly one zone.
    expect(panelsOf(state!)).toEqual(ALL_PANELS);
    for (const def of SIDEBAR_PANELS) {
      if (def.id !== "projectFiles" && def.id !== "git") {
        expect(state![def.defaultZone].entries).toContain(def.id);
      }
    }
  });

  test("an open panel must be in its zone", () => {
    const state = parseZoneState({
      left: { entries: ["projectFiles"], active: "git", size: 300 },
      bottom: { entries: ["git"], active: "git", size: 250 },
      right: { entries: [], active: "comments", size: 300 },
    });
    expect(state?.left.active).toBeNull();
    expect(state?.bottom.active).toBe("git");
    expect(state?.right.active).toBeNull();
  });

  test("sizes grow to the zone's minimum, and a missing size takes the initial one", () => {
    const state = parseZoneState({
      left: { entries: [], active: null, size: 10 },
      bottom: { entries: [], active: null, size: "big" },
      right: { entries: [], active: null, size: 0 },
    });
    expect(state?.left.size).toBe(ZONE_MIN_SIZES.left);
    expect(state?.bottom.size).toBe(ZONE_INITIAL_SIZES.bottom);
    expect(state?.right.size).toBe(ZONE_INITIAL_SIZES.right);
  });

  test("is null when it isn't a zones' state", () => {
    expect(parseZoneState(null)).toBeNull();
    expect(parseZoneState("zones")).toBeNull();
    expect(parseZoneState({ left: {}, bottom: {} })).toBeNull();
  });
});

describe("createDefaultZoneState", () => {
  test("places every panel once, with an open panel only among its zone's", () => {
    const state = createDefaultZoneState();
    expect(panelsOf(state)).toEqual(ALL_PANELS);
    for (const slot of [state.left, state.bottom, state.right]) {
      if (slot.active !== null) expect(slot.entries).toContain(slot.active);
    }
  });
});

describe("zoneStoreFields / zoneStateOf", () => {
  test("round-trip through the tools-bar store's fields", () => {
    const state: ZoneState = {
      left: { entries: ["projectFiles"], active: "projectFiles", size: 280 },
      bottom: { entries: ["git", "logs", "changes"], active: null, size: 200 },
      right: { entries: ["comments"], active: null, size: 330 },
    };
    const fields = zoneStoreFields(state);
    expect(fields.bottomEntries).toEqual([
      { panelId: "git" },
      { panelId: "logs" },
      { panelId: "changes" },
    ]);
    expect(fields.sidebarSizes).toEqual({ left: 280, bottom: 200, right: 330 });
    expect(zoneStateOf(fields)).toEqual(state);
  });
});
