import { afterEach, describe, expect, jest, mock, test } from "bun:test";

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

const originalClient = await import("@/api/client");
mock.module("@/api/client", () => ({
  ...originalClient,
  putStore: jest.fn(async () => ({ success: true })),
}));

const { LayoutSection } = await import("./LayoutSection");
const { useSettingsStore } = await import("@/store/settings-store");

const initialLayout = structuredClone(useSettingsStore.getState().layout);

afterEach(() => {
  cleanup();
  useSettingsStore.setState({ layout: structuredClone(initialLayout) });
});

/** The panels the section lists, in order. */
function listed(): string[] {
  const list = screen.getByTestId("layout-left-panels");
  return within(list)
    .getAllByText(/^(Project Files|Changes|Comments|Git|Logs)$/)
    .map((el) => el.textContent ?? "");
}

describe("LayoutSection", () => {
  test("lists the left side's panels only, with no right side", () => {
    render(<LayoutSection />);

    expect(listed()).toEqual(["Project Files", "Changes", "Comments"]);
    expect(screen.queryByText(/right/i)).toBeNull();
  });

  test("settings saved with Comments on the right list it on the left, after the saved order", () => {
    // As saved before the sides were fixed: the stored row has a right side
    const saved: unknown = {
      zoneDefaults: { left: false, bottom: false, right: { size: 320, activePanel: "comments" } },
      zonePanelOrder: {
        left: ["changes", "projectFiles"],
        bottom: ["git", "logs"],
        right: ["comments"],
      },
    };
    useSettingsStore.setState({ layout: saved as typeof initialLayout });
    render(<LayoutSection />);

    expect(listed()).toEqual(["Changes", "Project Files", "Comments"]);
  });

  test("a width opens the side by default with the top panel; 0 keeps it closed", () => {
    render(<LayoutSection />);
    const width = screen.getByLabelText("Left side width");

    fireEvent.change(width, { target: { value: "300" } });
    expect(useSettingsStore.getState().layout.zoneDefaults.left).toEqual({
      size: 300,
      activePanel: "projectFiles",
    });
    expect(screen.getByText("Default")).toBeTruthy();

    fireEvent.change(width, { target: { value: "0" } });
    expect(useSettingsStore.getState().layout.zoneDefaults.left).toBe(false);
  });
});
