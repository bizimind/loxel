import { afterEach, describe, expect, mock, test } from "bun:test";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { IDockviewHeaderActionsProps } from "dockview-react";

import { NewTabMenu } from "./new-tab-menu";

afterEach(cleanup);

describe("NewTabMenu", () => {
  test("opens the chosen panel as a tab of its own group", async () => {
    const order: string[] = [];
    const setActive = mock(() => order.push("activate the group's tab"));
    const onCreate = () => order.push("create a terminal");
    window.addEventListener("loxel-create-terminal", onCreate);
    try {
      const group = { activePanel: { api: { setActive } } };
      render(<NewTabMenu group={group as unknown as IDockviewHeaderActionsProps["group"]} />);

      fireEvent.click(screen.getByRole("button", { name: "New Tab" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: /New Terminal/ }));

      expect(order).toEqual(["activate the group's tab", "create a terminal"]);
    } finally {
      window.removeEventListener("loxel-create-terminal", onCreate);
    }
  });
});
