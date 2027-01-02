import { afterEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, render } from "@testing-library/react";

import { stubElectronAPI } from "@/test/electron-api-stub";

import { holdPanelFocus, isPanelFocusHeld, releasePanelFocus } from "./focus-hold";
import { registerPanelFocus, requestPanelFocus, resetPanelFocusRequest } from "./panel-focus";

/** A panel's content with a focus handler registered for it, which focuses its input if `takes`. */
function panel(takes = true) {
  const content = document.createElement("div");
  const input = document.createElement("input");
  content.append(input);
  document.body.append(content);
  const focus = mock(() => {
    if (takes) input.focus();
    return takes;
  });
  const unregister = registerPanelFocus("panel", focus);
  return { content, focus, unregister };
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
  resetPanelFocusRequest();
  document.body.replaceChildren();
  delete window.electronAPI;
});

describe("held focus", () => {
  test("leaves the panels alone until the user clicks", () => {
    const { content, focus, unregister } = panel();
    holdPanelFocus();
    requestPanelFocus("panel", content);
    expect(focus).not.toHaveBeenCalled();

    window.dispatchEvent(new Event("pointerdown"));
    requestPanelFocus("panel", content);
    expect(focus).toHaveBeenCalledTimes(1);
    unregister();
  });

  test("drops a request made just before, still waiting for its panel", async () => {
    const { content, focus, unregister } = panel(false);
    requestPanelFocus("panel", content);
    expect(focus).toHaveBeenCalledTimes(1);
    holdPanelFocus();
    await frame();
    expect(focus).toHaveBeenCalledTimes(1);
    unregister();
  });

  test("ends when the user presses a control with the keyboard", () => {
    const { container } = render(<button />);
    holdPanelFocus();
    container.querySelector("button")!.click();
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
