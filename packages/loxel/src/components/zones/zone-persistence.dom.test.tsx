import { afterEach, describe, expect, mock, test } from "bun:test";

import { cleanup, renderHook, waitFor } from "@testing-library/react";

import { localRef } from "@/api/local-server";

/** What the server's store holds, by key; nothing is stored until something writes it. */
const stored = new Map<string, string>();
const originalClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...originalClient,
  getStore: async (key: string) => stored.get(key) ?? null,
  putStore: async (key: string, value: string) => void stored.set(key, value),
}));

const { useZonePersistence, ZONE_STATE_PREFIX, ZONE_STATE_VERSION, createDefaultZoneState } =
  await import("./zone-persistence");
const { layoutSessionRow } = await import("@/components/dockview/layout-storage");
const { LAYOUT_VERSION } = await import("@/components/dockview/default-layout");
const { layoutKeyOf } = await import("@/store/active-worktree");
const { getWorktreeToolsBar } = await import("@/store/worktree-tools-bar");

afterEach(() => {
  cleanup();
  stored.clear();
});

/** A worktree no other test uses: the window's cache of shown zones is shared. */
let next = 0;
function freshWorktree() {
  return localRef(`/repo-${next++}`);
}

function storedZones(key: ReturnType<typeof layoutKeyOf>) {
  const raw = stored.get(layoutSessionRow(ZONE_STATE_PREFIX, key));
  return raw ? (JSON.parse(raw) as { version: number; data: unknown }) : null;
}

describe("useZonePersistence", () => {
  test("a worktree with nothing stored starts from the defaults, written for the window", async () => {
    const worktree = freshWorktree();
    const key = layoutKeyOf(worktree);
    const { result } = renderHook(() => useZonePersistence(key));
    await waitFor(() => expect(result.current).toBe(true));

    const defaults = createDefaultZoneState();
    const store = getWorktreeToolsBar(worktree).getState();
    expect(store.leftEntries.map((e) => e.panelId)).toEqual(defaults.left.entries);
    expect(store.activeBottomPanel).toBe(defaults.bottom.active);
    expect(storedZones(key)).toEqual({ version: ZONE_STATE_VERSION, data: defaults });
  });

  test("loads the stored zones into the worktree's store, leaving out the app's buttons", async () => {
    const worktree = freshWorktree();
    const key = layoutKeyOf(worktree);
    const zones = {
      left: { entries: ["comments"], active: "comments", size: 333 },
      bottom: { entries: ["git", "logs"], active: null, size: 222 },
      right: {
        entries: ["notifications", "projectFiles", "changes", "settings", "resourceMonitor"],
        active: "changes",
        size: 444,
      },
    };
    stored.set(
      layoutSessionRow(ZONE_STATE_PREFIX, key),
      JSON.stringify({ version: ZONE_STATE_VERSION, data: zones }),
    );
    const { result } = renderHook(() => useZonePersistence(key));
    await waitFor(() => expect(result.current).toBe(true));

    const store = getWorktreeToolsBar(worktree).getState();
    // Zones stored with the right zone and the app-wide buttons: the right zone's panels go left
    // (closed) and the buttons are the app's
    expect(store.leftEntries.map((e) => e.panelId)).toEqual([
      "comments",
      "projectFiles",
      "changes",
    ]);
    expect(store.activeLeftPanel).toBe("comments");
    expect(store.activeBottomPanel).toBeNull();
    expect(store.sidebarSizes).toEqual({ left: 333, bottom: 222 });
  });

  test("migrates the zones of the outer dockview layout stored before, and stores them", async () => {
    const worktree = freshWorktree();
    const key = layoutKeyOf(worktree);
    const leaf = (id: string, views: string[], size: number) => ({
      type: "leaf",
      data: { id, views, activeView: views[0] },
      size,
    });
    const outer = {
      grid: {
        orientation: "VERTICAL",
        root: {
          type: "branch",
          size: 1600,
          data: [
            {
              type: "branch",
              size: 700,
              data: [
                // Git was in the left zone, which it no longer may be
                leaf("l", ["changes", "git"], 260),
                leaf("c", ["centerHost"], 1000),
                leaf("r", ["comments"], 0),
              ],
            },
            leaf("b", ["logs", "projectFiles"], 0),
          ],
        },
      },
      panels: {},
    };
    stored.set(
      layoutSessionRow("outer", key),
      JSON.stringify({ version: LAYOUT_VERSION, data: outer }),
    );
    const { result } = renderHook(() => useZonePersistence(key));
    await waitFor(() => expect(result.current).toBe(true));

    const store = getWorktreeToolsBar(worktree).getState();
    // Project Files, out of the bottom zone it may no longer be in, and Comments, off the right,
    // join their default zone; Git goes back to the bottom.
    expect(store.leftEntries).toEqual([
      { panelId: "changes" },
      { panelId: "projectFiles" },
      { panelId: "comments" },
    ]);
    expect(store.bottomEntries).toEqual([{ panelId: "logs" }, { panelId: "git" }]);
    expect(store.activeLeftPanel).toBe("changes");
    expect(store.activeBottomPanel).toBeNull();
    expect(store.sidebarSizes.left).toBe(260);
    expect(storedZones(key)?.data).toMatchObject({
      left: { entries: ["changes", "projectFiles", "comments"], active: "changes", size: 260 },
    });
    // The outer row stays as it was.
    expect(stored.has(layoutSessionRow("outer", key))).toBe(true);
  });

  test("writes zone changes", async () => {
    const worktree = freshWorktree();
    const key = layoutKeyOf(worktree);
    const { result, unmount } = renderHook(() => useZonePersistence(key));
    await waitFor(() => expect(result.current).toBe(true));
    const store = getWorktreeToolsBar(worktree);

    stored.clear();
    store.setState({ activeLeftPanel: "changes", sidebarSizes: { left: 301, bottom: 202 } });
    // Unmounting flushes the debounced write.
    unmount();

    const written = storedZones(key);
    expect(written?.data).toEqual({
      left: { entries: ["projectFiles", "changes", "comments"], active: "changes", size: 301 },
      bottom: { entries: ["git", "logs"], active: null, size: 202 },
    });
  });

  test("Home has no zones, so it is ready at once and stores nothing", () => {
    const { result } = renderHook(() => useZonePersistence(layoutKeyOf(null)));
    expect(result.current).toBe(true);
    expect(stored.size).toBe(0);
  });
});
