import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";

import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { IDockviewPanelProps } from "dockview-react";

import { type ServerId, toServerId, worktreeRef } from "@/api/worktree-ref";
import type { WsClientMessage } from "@/api/ws-protocol";

/** Another server, holding the same paths as the window's. */
const THERE = toServerId("other-server");
const WORKTREE = worktreeRef(THERE, "/repo");

/** What each server's connection was sent. */
const sent: Array<{ server: ServerId; message: WsClientMessage }> = [];
const originalClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...originalClient,
  getStore: async () => null,
  putStore: async () => {},
  sendTo: (server: ServerId, message: WsClientMessage) => sent.push({ server, message }),
}));

// Panels that render nothing: only their removal is under test.
function Blank(_props: IDockviewPanelProps) {
  return null;
}
mock.module("./panels", () => ({
  centerComponents: { terminal: Blank, codeeditor: Blank },
  centerTabComponents: {},
  homeComponents: {},
  homeTabComponents: {},
}));

const { registerPanelFocus, resetPanelFocusRequest } = await import("@/lib/panel-focus");
const { WorktreeCenter } = await import("./CenterHost");
const { getCenterApi } = await import("@/store/tools-bar");
const { activeWorktreeFields, useWorktreeStore } = await import("@/store/worktrees");

afterEach(() => {
  cleanup();
  sent.length = 0;
  useWorktreeStore.setState(activeWorktreeFields(null));
});

describe("closing a center panel", () => {
  test("tells the server of its layout, not the window's", async () => {
    useWorktreeStore.setState(activeWorktreeFields(WORKTREE));
    render(<WorktreeCenter />);
    await waitFor(() => expect(getCenterApi()).not.toBeNull());
    const center = getCenterApi()!;

    act(() => {
      center.addPanel({ id: "terminal-1", component: "terminal", params: { terminalId: "t1" } });
      center.addPanel({
        id: "codeeditor-/elsewhere/a.ts",
        component: "codeeditor",
        params: { filePath: "/elsewhere/a.ts" },
      });
    });
    act(() => {
      for (const panel of [...center.panels]) center.removePanel(panel);
    });

    const closes = sent.filter(({ message }) =>
      ["terminal_destroy", "close_external_file"].includes(message.type),
    );
    expect(closes).toEqual([
      { server: THERE, message: { type: "terminal_destroy", id: "t1" } },
      {
        server: THERE,
        message: {
          type: "close_external_file",
          worktreePath: "/repo",
          filePath: "/elsewhere/a.ts",
        },
      },
    ]);
  });
});

describe("pressing an inactive tab of a group that doesn't have focus", () => {
  /** Presses a background tab of the group beside the active one, up to the next frame. */
  async function pressBackgroundTab(button: "left" | "right") {
    useWorktreeStore.setState(activeWorktreeFields(WORKTREE));
    render(<WorktreeCenter />);
    await waitFor(() => expect(getCenterApi()).not.toBeNull());
    const center = getCenterApi()!;
    const add = (id: string, direction?: "right") =>
      center.addPanel({
        id,
        component: "codeeditor",
        params: {},
        ...(direction && { position: { direction } }),
      });
    act(() => {
      add("pressed");
      add("shown");
      add("elsewhere", "right");
    });
    const focused: string[] = [];
    const unregister = ["pressed", "shown"].map((id) =>
      registerPanelFocus(id, () => {
        focused.push(id);
        return true;
      }),
    );
    resetPanelFocusRequest();
    const frames: FrameRequestCallback[] = [];
    spyOn(globalThis, "requestAnimationFrame").mockImplementation((frame) => frames.push(frame));

    const pressed = center.getPanel("pressed")!;
    fireEvent.pointerDown(pressed.view.tab.element.closest(".dv-tab")!, {
      button: button === "left" ? 0 : 2,
    });
    // The left button's press activates the group; the right one's does as the tab takes focus
    if (button === "right") act(() => pressed.group.api.setActive());
    expect(center.activePanel?.id).toBe("shown");
    return {
      center,
      focused,
      runFrame: () =>
        act(() => {
          for (const frame of frames.splice(0)) frame(0);
        }),
      cleanUp: () => {
        for (const off of unregister) off();
        resetPanelFocusRequest();
        mock.restore();
      },
    };
  }

  test("never focuses the tab it was showing", async () => {
    const { center, focused, runFrame, cleanUp } = await pressBackgroundTab("left");
    // Dockview switches to the pressed tab in this frame
    runFrame();
    expect(center.activePanel?.id).toBe("pressed");
    expect(focused).toContain("pressed");
    expect(focused).not.toContain("shown");
    cleanUp();
  });

  test("focuses the tab it was showing once the press turns out not to switch", async () => {
    const { focused, runFrame, cleanUp } = await pressBackgroundTab("right");
    expect(focused).toEqual([]);
    runFrame();
    expect(focused).toContain("shown");
    cleanUp();
  });
});
