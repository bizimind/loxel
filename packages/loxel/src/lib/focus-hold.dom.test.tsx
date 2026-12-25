import { afterEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, render } from "@testing-library/react";
import type { DockviewPanelApi } from "dockview-react";

import { usePanelActivationFocus } from "@/hooks/usePanelActivationFocus";
import { stubElectronAPI } from "@/test/electron-api-stub";

import { holdFocusOn, holdPanelFocus, isPanelFocusHeld, releasePanelFocus } from "./focus-hold";

/** An active panel's API; `activate` fires the event of activating it. */
function activePanel() {
  let onActive = () => {};
  const api = {
    id: "panel",
    isActive: true,
    isGroupActive: true,
    onDidActiveChange: (listener: () => void) => {
      onActive = listener;
      return { dispose: () => {} };
    },
    onDidActiveGroupChange: () => ({ dispose: () => {} }),
    onDidGroupChange: () => ({ dispose: () => {} }),
  } as unknown as DockviewPanelApi;
  return { api, activate: () => onActive() };
}

const frame = () =>
  act(async () => {
    const { promise, resolve } = Promise.withResolvers<number>();
    requestAnimationFrame(resolve);
    await promise;
  });

afterEach(() => {
  cleanup();
  releasePanelFocus();
  delete window.electronAPI;
});

describe("held focus", () => {
  test("leaves the panels alone, on mount and activation, until the user clicks", async () => {
    const { api, activate } = activePanel();
    const focus = mock();
    function Panel() {
      usePanelActivationFocus(api, focus);
      return <input />;
    }
    holdPanelFocus();
    render(<Panel />);
    activate();
    await frame();
    expect(focus).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("pointerdown"));
    activate();
    await frame();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  test("drops the focus of a request made just before", async () => {
    const focus = mock();
    const { api } = activePanel();
    function Panel() {
      usePanelActivationFocus(api, focus);
      return null;
    }
    render(<Panel />);
    holdPanelFocus();
    await frame();
    expect(focus).not.toHaveBeenCalled();
  });

  test("ends when the user presses a control with the keyboard", () => {
    const { container } = render(<button />);
    holdPanelFocus();
    container.querySelector("button")!.click();
    expect(isPanelFocusHeld()).toBe(false);
  });

  test("typing doesn't end it, even after a hold on an element that typing ends", () => {
    const { container } = render(<input />);
    const input = container.querySelector("input")!;
    holdFocusOn(input);
    holdPanelFocus();
    window.dispatchEvent(new Event("keydown"));
    expect(isPanelFocusHeld()).toBe(true);

    releasePanelFocus();
    holdFocusOn(input);
    window.dispatchEvent(new Event("keydown"));
    expect(isPanelFocusHeld()).toBe(false);
  });

  test("takes focus from what has it, and ends when the user clicks into a page", () => {
    let focusPage = () => {};
    window.electronAPI = stubElectronAPI({
      onWebviewFocused: (callback) => {
        focusPage = callback;
        return () => {};
      },
    });
    const { container } = render(<input />);
    container.querySelector("input")!.focus();
    holdPanelFocus();
    expect(document.activeElement).toBe(document.body);
    expect(isPanelFocusHeld()).toBe(true);
    focusPage();
    expect(isPanelFocusHeld()).toBe(false);
  });
});
