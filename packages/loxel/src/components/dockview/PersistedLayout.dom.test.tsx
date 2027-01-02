import { afterEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { DockviewApi, IDockviewPanelProps } from "dockview-react";

import { localRef } from "@/api/local-server";
import { type ServerId, toServerId, worktreeRef } from "@/api/worktree-ref";

/** What the server's store holds, by key; nothing is stored until the layout writes it. */
const stored = new Map<string, string>();
const originalClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...originalClient,
  getStore: async (key: string) => stored.get(key) ?? null,
  putStore: async (key: string, value: string) => void stored.set(key, value),
}));

const { PersistedLayoutComponent } = await import("./PersistedLayout");
const { useLayoutServer } = await import("./panel-context");
const { layoutCanonicalKey } = await import("@/lib/layout-key-schema");
const { layoutKeyOf } = await import("@/store/active-worktree");

const PATH = "/repo";
const HERE = localRef(PATH);
/** The same path on another server. */
const THERE = worktreeRef(toServerId("other-server"), PATH);

/** Each render of a probe panel: the layout it was created for, and the server it was given. */
const seen: { layout: ServerId; server: ServerId }[] = [];
function Probe(props: IDockviewPanelProps<{ layout: ServerId }>) {
  seen.push({ layout: props.params.layout, server: useLayoutServer() });
  return null;
}
const components = { probe: Probe };

function layoutFor(server: ServerId) {
  return (api: DockviewApi) =>
    api.addPanel({ id: `probe-${server}`, component: "probe", params: { layout: server } });
}

afterEach(() => {
  cleanup();
  stored.clear();
  seen.length = 0;
});

describe("PersistedLayoutComponent", () => {
  test("a layout of the same path on another server, mounted in its place, gives its panels that server", async () => {
    // Keyed by its layout, as the editor area is: another key mounts another layout.
    const view = render(
      <PersistedLayoutComponent
        key={layoutKeyOf(HERE)}
        storagePrefix="test"
        layoutKey={layoutKeyOf(HERE)}
        layoutVersion={1}
        createDefaultLayout={layoutFor(HERE.server)}
        components={components}
      />,
    );
    await waitFor(() => expect(seen.length).toBeGreaterThan(0));

    act(() =>
      view.rerender(
        <PersistedLayoutComponent
          key={layoutKeyOf(THERE)}
          storagePrefix="test"
          layoutKey={layoutKeyOf(THERE)}
          layoutVersion={1}
          createDefaultLayout={layoutFor(THERE.server)}
          components={components}
        />,
      ),
    );

    await waitFor(() => expect(seen.some(({ layout }) => layout === THERE.server)).toBe(true));
    // Every panel only ever sees the server of the layout it was created for.
    expect(seen.every(({ layout, server }) => layout === server)).toBe(true);
    // Stored under the bare path on the window's server; the other server's layout is not stored
    // there, so it never took the window's row of the same path.
    expect([...stored.keys()]).toHaveLength(1);
    expect([...stored.keys()].every((key) => key.endsWith(`:test:${PATH}`))).toBe(true);
  });

  test("restores a center layout saved with numeric group ids whole, and saves the new ids", async () => {
    const leaf = (id: string, view: string) => ({
      type: "leaf",
      data: { id, views: [view], activeView: view },
      size: 500,
    });
    const panel = (id: string) => [id, { id, contentComponent: "probe", params: {}, title: id }];
    const data = {
      grid: {
        root: { type: "branch", data: [leaf("1", "a"), leaf("2", "b")], size: 800 },
        width: 1000,
        height: 800,
        orientation: "HORIZONTAL",
      },
      panels: Object.fromEntries([panel("a"), panel("b")]),
      activeGroup: "2",
    };
    stored.set(layoutCanonicalKey("center", PATH), JSON.stringify({ version: 1, data }));
    const apiRef: { current: DockviewApi | null } = { current: null };
    render(
      <PersistedLayoutComponent
        storagePrefix="center"
        layoutKey={layoutKeyOf(HERE)}
        layoutVersion={1}
        createDefaultLayout={() => {}}
        components={components}
        apiRef={apiRef}
      />,
    );
    await waitFor(() => expect(apiRef.current?.panels).toHaveLength(2));

    const [first, second] = apiRef.current!.groups;
    expect([first!.id, second!.id].every((id) => /^g[0-9a-f]{4}$/.test(id))).toBe(true);
    expect([first!, second!].map((group) => group.panels.map(({ id }) => id))).toEqual([
      ["a"],
      ["b"],
    ]);
    expect(apiRef.current!.activeGroup).toBe(second);
    const session = [...stored].find(([key]) => key.startsWith("layout:session:"));
    expect(JSON.parse(session![1])).toMatchObject({
      version: 1,
      data: { activeGroup: second!.id },
    });
  });
});
