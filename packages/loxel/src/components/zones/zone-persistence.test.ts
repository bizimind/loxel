import { describe, expect, test } from "bun:test";

import { SIDEBAR_PANELS, ZONE_INITIAL_SIZES, ZONE_MIN_SIZES } from "@/store/panel-config";

import {
  createDefaultZoneState,
  parseZoneState,
  zoneStateOf,
  zoneStoreFields,
  type ZoneState,
} from "./zone-persistence";

const ALL_PANELS = SIDEBAR_PANELS.map((def) => def.id).toSorted();

function panelsOf(state: ZoneState) {
  return [...state.left.entries, ...state.bottom.entries].toSorted();
}

describe("parseZoneState", () => {
  test("keeps a valid state as it is", () => {
    const state: ZoneState = {
      left: { entries: ["comments", "projectFiles", "changes"], active: "changes", size: 300 },
      bottom: { entries: ["logs", "git"], active: null, size: 250 },
    };
    expect(parseZoneState(state)).toEqual(state);
  });

  test("a right zone stored before the sides were fixed is ignored: its panels go left, closed", () => {
    const state = parseZoneState({
      left: { entries: ["comments"], active: "comments", size: 300 },
      bottom: { entries: ["git", "logs"], active: null, size: 250 },
      right: { entries: ["changes", "projectFiles"], active: "changes", size: 400 },
    });
    expect(state).toEqual({
      // After the left zone's own, in their default order
      left: { entries: ["comments", "projectFiles", "changes"], active: "comments", size: 300 },
      bottom: { entries: ["git", "logs"], active: null, size: 250 },
    });
  });

  test("drops the app-wide buttons zones held for a while", () => {
    const state = parseZoneState({
      left: { entries: ["settings", "projectFiles", "changes"], active: null, size: 300 },
      bottom: { entries: ["git", "logs", "notifications"], active: null, size: 250 },
    });
    expect(state?.left.entries).toEqual(["projectFiles", "changes", "comments"]);
    expect(state?.bottom.entries).toEqual(["git", "logs"]);
  });

  test("drops unknown, duplicated and misplaced panels and adds missing ones to their zone", () => {
    const state = parseZoneState({
      left: { entries: ["changes", "nope", "changes", 7, "git"], active: null, size: 300 },
      bottom: { entries: ["logs", "projectFiles"], active: "logs", size: 250 },
    });
    // The stored places come first; a missing panel is added after them.
    expect(state?.left.entries).toEqual(["changes", "projectFiles", "comments"]);
    expect(state?.bottom.entries).toEqual(["logs", "git"]);
    expect(panelsOf(state!)).toEqual(ALL_PANELS);
  });

  test("an open panel must be in its zone", () => {
    const state = parseZoneState({
      left: { entries: ["projectFiles"], active: "git", size: 300 },
      bottom: { entries: ["git"], active: "git", size: 250 },
    });
    expect(state?.left.active).toBeNull();
    expect(state?.bottom.active).toBe("git");
  });

  test("sizes grow to the zone's minimum, and a missing size takes the initial one", () => {
    const state = parseZoneState({
      left: { entries: [], active: null, size: 10 },
      bottom: { entries: [], active: null, size: "big" },
    });
    expect(state?.left.size).toBe(ZONE_MIN_SIZES.left);
    expect(state?.bottom.size).toBe(ZONE_INITIAL_SIZES.bottom);
  });

  test("is null when it isn't a zones' state", () => {
    expect(parseZoneState(null)).toBeNull();
    expect(parseZoneState("zones")).toBeNull();
    expect(parseZoneState({ left: {} })).toBeNull();
  });
});

describe("createDefaultZoneState", () => {
  test("places every panel once in its zone, with an open panel only among its zone's", () => {
    const state = createDefaultZoneState();
    expect(panelsOf(state)).toEqual(ALL_PANELS);
    for (const def of SIDEBAR_PANELS) expect(state[def.zone].entries).toContain(def.id);
    for (const slot of [state.left, state.bottom]) {
      if (slot.active !== null) expect(slot.entries).toContain(slot.active);
    }
  });
});

describe("zoneStoreFields / zoneStateOf", () => {
  test("round-trip through the tools-bar store's fields", () => {
    const state: ZoneState = {
      left: { entries: ["comments", "projectFiles", "changes"], active: "projectFiles", size: 280 },
      bottom: { entries: ["logs", "git"], active: null, size: 200 },
    };
    const fields = zoneStoreFields(state);
    expect(fields.bottomEntries).toEqual([{ panelId: "logs" }, { panelId: "git" }]);
    expect(fields.sidebarSizes).toEqual({ left: 280, bottom: 200 });
    expect(zoneStateOf(fields)).toEqual(state);
  });
});
