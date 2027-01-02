import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import { wsClient } from "@/api/client";
import { localServerId } from "@/api/local-server";
import type { ServerNotification } from "@/api/notification-model";
import { useAppPanelsStore } from "@/store/app-panels";
import { usePanelNotificationStore } from "@/store/panel-notifications";
import { useUIStore } from "@/store/ui";
import { useWorktreeStore } from "@/store/worktrees";

import { NotificationBell } from "./NotificationBell";
import { NotificationList } from "./NotificationList";

function build(n: number): ServerNotification {
  return {
    id: `build-${n}`,
    timestamp: n,
    source: {
      kind: "browser",
      panelId: "panel-1",
      worktreePath: "/wt/feature",
      origin: "http://localhost:5173",
      ref: `ref-${n}`,
    },
    title: `Build ${n}`,
    urgency: "normal",
  };
}

const AGENT: ServerNotification = {
  id: "agent",
  timestamp: 0,
  source: { kind: "terminal", panelId: "terminal-1", worktreePath: "/wt/feature" },
  title: "Agent needs input",
  urgency: "normal",
};

let send: ReturnType<typeof spyOn<typeof wsClient, "send">>;

beforeEach(() => {
  send = spyOn(wsClient, "send").mockImplementation(() => {});
  usePanelNotificationStore.getState().syncAll(localServerId(), [build(2), build(1), AGENT]);
});

afterEach(() => {
  cleanup();
  send.mockRestore();
  useAppPanelsStore.setState((s) => ({
    modes: { ...s.modes, notifications: "popover" },
    open: null,
  }));
  useWorktreeStore.setState({ activeWorktree: null });
  usePanelNotificationStore.getState().clearFromServer(localServerId());
});

async function openBell() {
  render(<NotificationBell />);
  fireEvent.click(screen.getByRole("button"));
  await screen.findByText("Notifications");
}

/** The rows' titles, in order. */
const titles = () =>
  screen.getAllByText(/^(Build \d|Agent needs input)$/).map((el) => el.textContent);

describe("the notification bell", () => {
  test("stacks a site's notifications above the older terminal one", async () => {
    await openBell();

    expect(titles()).toEqual(["Build 2", "Agent needs input"]);
    expect(screen.getByRole("button", { name: /^\+1 more/ })).toBeInTheDocument();
  });

  test("keeps an expanded stack open as the site notifies again", async () => {
    await openBell();
    fireEvent.click(screen.getByRole("button", { name: /^\+1 more/ }));

    act(() => usePanelNotificationStore.getState().addFromServer(localServerId(), build(3)));

    expect(titles()).toEqual(["Build 3", "Build 2", "Build 1", "Agent needs input"]);
  });

  test("shows a stack left with one notification as a plain row", async () => {
    await openBell();
    fireEvent.click(screen.getByRole("button", { name: /^\+1 more/ }));

    act(() => usePanelNotificationStore.getState().removeFromServer(localServerId(), "build-1"));

    expect(titles()).toEqual(["Build 2", "Agent needs input"]);
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("button", { name: /more from/ })).toBeNull();
  });
});

describe("popover and panel modes", () => {
  test("the popover switches to a panel, opened in the app panel column", async () => {
    await openBell();
    fireEvent.click(screen.getByRole("button", { name: "Open as a panel" }));

    expect(useAppPanelsStore.getState().modes.notifications).toBe("panel");
    expect(useAppPanelsStore.getState().open).toBe("notifications");
    // The bell now toggles the panel, pressed while it is open
    expect(screen.getByRole("button", { name: "Notifications" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  test("the panel switches back to the popover, closing the panel and opening the popover", () => {
    useAppPanelsStore.setState((s) => ({
      modes: { ...s.modes, notifications: "panel" },
      open: "notifications",
    }));
    const toggles = useUIStore.getState().notificationsPopoverToggles;
    render(<NotificationList mode="panel" />);

    fireEvent.click(screen.getByRole("button", { name: "Open as a popover" }));

    expect(useAppPanelsStore.getState().modes.notifications).toBe("popover");
    expect(useAppPanelsStore.getState().open).toBeNull();
    expect(useUIStore.getState().notificationsPopoverToggles).toBe(toggles + 1);
  });
});
