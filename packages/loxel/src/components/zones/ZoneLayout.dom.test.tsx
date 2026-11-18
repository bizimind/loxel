import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { localRef } from "@/api/local-server";
import { layoutKeyOf } from "@/store/active-worktree";
import { ZONE_INITIAL_SIZES, ZONE_MIN_SIZES } from "@/store/panel-config";
import { purgeWorktreeStores } from "@/store/worktree-store";
import { getCurrentWorktreeToolsBar } from "@/store/worktree-tools-bar";
import { activeWorktreeFields, useWorktreeStore } from "@/store/worktrees";

/** Trivial panels, each naming itself. */
function fakePanel(name: string) {
  return function FakePanel() {
    return <div>{`${name} content`}</div>;
  };
}

mock.module("@/components/dockview/panels", () => ({
  zonePanels: {
    projectFiles: { Component: fakePanel("projectFiles") },
    changes: { Component: fakePanel("changes") },
    git: { Component: fakePanel("git") },
    comments: { Component: fakePanel("comments") },
    logs: { Component: fakePanel("logs"), mountOnlyWhenShown: true },
  },
}));
mock.module("./zone-persistence", () => ({ useZonePersistence: () => true }));

const { ZoneLayout } = await import("./ZoneLayout");

const WT = localRef("/repo/wt");

const zone = (name: string) => document.querySelector<HTMLElement>(`[data-zone="${name}"]`)!;
const panelHost = (id: string) => document.querySelector<HTMLElement>(`[data-zone-panel="${id}"]`);
const state = () => getCurrentWorktreeToolsBar().getState();

function renderZones() {
  return render(
    <ZoneLayout layoutKey={layoutKeyOf(WT)}>
      <div>editor area</div>
    </ZoneLayout>,
  );
}

/** A drag event's data carrying `types`, with `data` for each type. */
function dataTransfer(data: Record<string, string>) {
  return {
    types: Object.keys(data),
    getData: (type: string) => data[type] ?? "",
    dropEffect: "none",
  };
}

beforeEach(() => {
  purgeWorktreeStores(WT);
  useWorktreeStore.setState(activeWorktreeFields(WT));
  getCurrentWorktreeToolsBar().setState({
    leftEntries: [{ panelId: "projectFiles" }, { panelId: "changes" }],
    bottomEntries: [{ panelId: "git" }, { panelId: "logs" }],
    rightEntries: [{ panelId: "comments" }],
    activeLeftPanel: "changes",
    activeBottomPanel: null,
    activeRightPanel: null,
    sidebarSizes: { ...ZONE_INITIAL_SIZES },
  });
});

afterEach(() => {
  cleanup();
});

describe("ZoneLayout", () => {
  test("a zone shows its open panel and keeps its others mounted but hidden", () => {
    renderZones();

    expect(zone("left").hidden).toBe(false);
    expect(panelHost("changes")!.hidden).toBe(false);
    expect(panelHost("projectFiles")!.hidden).toBe(true);
    // Mounted though hidden, so switching back keeps its state.
    expect(screen.getByText("projectFiles content", { selector: "div" })).toBeTruthy();
    expect(screen.getByText("editor area")).toBeTruthy();
  });

  test("a zone with no open panel is collapsed to nothing", () => {
    renderZones();

    expect(zone("right").hasAttribute("data-open")).toBe(false);
    expect(zone("right").style.width).toBe("0px");
    expect(zone("bottom").hasAttribute("data-open")).toBe(false);
    expect(zone("bottom").style.height).toBe("0px");
  });

  test("the bottom zone takes no dropped panel", () => {
    getCurrentWorktreeToolsBar().setState({ activeBottomPanel: "git" });
    renderZones();
    const data = new DataTransfer();
    data.setData("application/x-loxel-panel", "changes");
    fireEvent.drop(zone("bottom"), { dataTransfer: data });

    expect(
      getCurrentWorktreeToolsBar()
        .getState()
        .bottomEntries.map((e) => e.panelId),
    ).not.toContain("changes");
  });

  test("Logs is mounted only while shown", () => {
    getCurrentWorktreeToolsBar().setState({ activeBottomPanel: "git" });
    renderZones();
    // Its zone shows another panel: not mounted, unlike the zone's other hidden panels.
    expect(screen.queryByText("logs content")).toBeNull();

    act(() => getCurrentWorktreeToolsBar().setState({ activeBottomPanel: "logs" }));
    expect(screen.getByText("logs content")).toBeTruthy();

    act(() => getCurrentWorktreeToolsBar().setState({ activeBottomPanel: "git" }));
    expect(screen.queryByText("logs content")).toBeNull();
  });

  test("dropping a dragged panel on a zone moves it there", () => {
    renderZones();

    fireEvent.drop(zone("left"), {
      dataTransfer: dataTransfer({ "application/x-loxel-panel": "comments" }),
    });

    expect(state().leftEntries.map((e) => e.panelId)).toEqual([
      "projectFiles",
      "changes",
      "comments",
    ]);
    expect(state().rightEntries).toEqual([]);
  });

  test("a drop that carries no panel (a file from the tree) is left alone", () => {
    renderZones();

    fireEvent.drop(zone("left"), { dataTransfer: dataTransfer({ "text/plain": "comments" }) });

    expect(state().rightEntries.map((e) => e.panelId)).toEqual(["comments"]);
  });

  test("the resize handle commits the dragged size", () => {
    renderZones();
    // happy-dom lays nothing out: give the row room for the zone to grow.
    Object.defineProperty(zone("left").parentElement!, "clientWidth", { value: 1200 });
    const handle = zone("left").querySelector<HTMLElement>("[role=separator]")!;

    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { buttons: 1, clientX: 400, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 400, pointerId: 1 });

    expect(state().sidebarSizes.left).toBe(ZONE_INITIAL_SIZES.left + 100);
  });

  test("a size dragged below the zone's minimum is kept at the minimum", () => {
    renderZones();
    Object.defineProperty(zone("left").parentElement!, "clientWidth", { value: 1200 });
    const handle = zone("left").querySelector<HTMLElement>("[role=separator]")!;

    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { buttons: 1, clientX: 50, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 50, pointerId: 1 });

    expect(state().sidebarSizes.left).toBe(ZONE_MIN_SIZES.left);
  });
});
