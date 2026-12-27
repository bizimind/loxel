import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";

import { act, cleanup, render } from "@testing-library/react";
import type { DockviewPanelApi } from "dockview-react";

import * as api from "@/api/client";
import { localRef, localServerId } from "@/api/local-server";
import { type WorktreeRef, toServerId, worktreeRef } from "@/api/worktree-ref";
import type { WsMessage } from "@/api/ws-protocol";
import { LayoutServerContext, PanelWorktreeProvider } from "@/components/dockview/panel-context";
import { dispatchLoxelEvent } from "@/lib/loxel-events";

import { MediaViewerPanel } from "./MediaViewerPanel";

const WT = "/repo/.worktrees/wt";
const FILE = `${WT}/logo.png`;

const panelApi = { updateParameters: () => {}, setTitle: () => {} } as unknown as DockviewPanelApi;

let stamp = { size: 10, mtimeMs: 1 };
let reads: Array<Promise<unknown>> = [];

beforeEach(() => {
  // happy-dom reports every frame it is not allowed to load; the frame's URL is all this checks.
  spyOn(console, "error").mockImplementation(() => {});
  stamp = { size: 10, mtimeMs: 1 };
  reads = [];
  spyOn(api, "getPathInfo").mockImplementation((path) => {
    const read = Promise.resolve({ path, isDir: false, ...stamp });
    reads.push(read);
    return read;
  });
});

afterEach(() => {
  cleanup();
  mock.restore();
});

function renderPanel(filePath = FILE) {
  const view = render(
    <LayoutServerContext.Provider value={localServerId()}>
      <PanelWorktreeProvider worktreePath={WT}>
        <MediaViewerPanel filePath={filePath} panelApi={panelApi} />
      </PanelWorktreeProvider>
    </LayoutServerContext.Provider>,
  );
  return () => view.container.querySelector("iframe")!.getAttribute("src");
}

/** Dispatch a resync of `wt`, and let the reads it starts and their comparison settle. */
async function resync(wt: WorktreeRef): Promise<void> {
  await act(async () => {
    dispatchLoxelEvent("loxel-worktree-files-resynced", { wt });
    await Promise.all(reads);
  });
  await act(() => Promise.all(reads));
}

describe("MediaViewerPanel after a resync", () => {
  test("keeps the media when the file did not change", async () => {
    const src = renderPanel();
    const before = src();
    await resync(localRef(WT));
    expect(src()).toBe(before);
  });

  test("reloads the media when the file changed while no push reached the window", async () => {
    const src = renderPanel();
    const before = src();
    await act(() => Promise.all(reads));
    stamp = { size: 12, mtimeMs: 2 };
    await resync(localRef("/repo/.worktrees/other"));
    expect(src()).toBe(before);
    // The same path on another server is another worktree's file.
    await resync(worktreeRef(toServerId("other-server"), WT));
    expect(src()).toBe(before);

    await resync(localRef(WT));
    expect(src()).not.toBe(before);
    expect(src()).toContain("&v=2");
  });
});

describe("MediaViewerPanel on a file from outside the worktree", () => {
  const OUTSIDE = "/elsewhere/clip.mp4";
  let sent: unknown[] = [];
  let handlers: Array<(message: WsMessage) => void> = [];

  beforeEach(() => {
    sent = [];
    handlers = [];
    spyOn(api, "sendTo").mockImplementation((_server, message) => {
      sent.push(message);
    });
    spyOn(api.wsClient, "subscribe").mockImplementation((handler) => {
      handlers.push((message) => handler(message, localServerId()));
      return () => {};
    });
  });

  const deliver = (message: WsMessage) => {
    for (const handler of handlers) handler(message);
  };
  const registration = { type: "register_external_files", worktreePath: WT, filePaths: [OUTSIDE] };

  test("adds it to Others again after a resync, or when Others changes", async () => {
    renderPanel(OUTSIDE);
    expect(sent).toEqual([]);

    await resync(localRef(WT));
    expect(sent).toEqual([registration]);

    deliver({ type: "external_files_changed", wtPath: WT, data: { entries: [] } });
    expect(sent).toEqual([registration, registration]);

    // Another worktree's resync or Others say nothing about this one's.
    await resync(localRef("/repo/.worktrees/other"));
    deliver({ type: "external_files_changed", wtPath: "/repo", data: { entries: [] } });
    expect(sent).toHaveLength(2);
  });

  test("sends nothing for a file in the worktree", async () => {
    renderPanel();
    await resync(localRef(WT));
    deliver({ type: "external_files_changed", wtPath: WT, data: { entries: [] } });
    expect(sent).toEqual([]);
  });
});
