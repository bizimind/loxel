import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { BrowserControlState } from "@/electron/browser-control-protocol";
import { resetBrowserControlStore, setBrowserControlState } from "@/store/browser-control";
import { stubElectronAPI } from "@/test/electron-api-stub";

import { BrowserControlIndicator } from "./BrowserControlIndicator";

const stopBrowserControl = mock();
const dismissBrowserControlNotice = mock();

beforeEach(() => {
  window.electronAPI = stubElectronAPI({ stopBrowserControl, dismissBrowserControlNotice });
});

afterEach(() => {
  cleanup();
  resetBrowserControlStore();
  delete window.electronAPI;
  stopBrowserControl.mockClear();
  dismissBrowserControlNotice.mockClear();
  Reflect.deleteProperty(document, "fullscreenElement");
});

const CONTROL = {
  terminalLabel: "pnpm dev",
  paused: false,
  clientConnected: true,
  refusedConnection: false,
};

function control(webContentsId: number, changes: Partial<typeof CONTROL> = {}): void {
  const state: BrowserControlState = { webContentsId, control: { ...CONTROL, ...changes } };
  act(() => setBrowserControlState(state));
}

const noWebview = { current: null };
const status = () => screen.getByRole("status").textContent;

describe("BrowserControlIndicator", () => {
  test("shows nothing while the tab isn't controlled", () => {
    control(2);
    render(<BrowserControlIndicator webContentsId={1} webviewRef={noWebview} />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("says who controls the tab, and Stop ends it", () => {
    control(1);
    render(<BrowserControlIndicator webContentsId={1} webviewRef={noWebview} />);
    expect(status()).toBe('Controlled by terminal "pnpm dev" · Stop');
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(stopBrowserControl).toHaveBeenCalledWith(1);
  });

  test("says when no client is connected and when control is paused", () => {
    control(1, { clientConnected: false, paused: true });
    render(<BrowserControlIndicator webContentsId={1} webviewRef={noWebview} />);
    expect(status()).toBe(
      'Controlled by terminal "pnpm dev" · no client connected · paused on another site · Stop',
    );
  });

  test("goes away once control ends", () => {
    control(1);
    render(<BrowserControlIndicator webContentsId={1} webviewRef={noWebview} />);
    act(() => setBrowserControlState({ webContentsId: 1, control: null }));
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("shows a refused connection until dismissed", () => {
    control(1, { refusedConnection: true });
    render(<BrowserControlIndicator webContentsId={1} webviewRef={noWebview} />);
    expect(screen.getByRole("alert").textContent).toBe(
      "Another program tried to connect to this tab's control and was refused",
    );
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(dismissBrowserControlNotice).toHaveBeenCalledWith(1);
  });

  test("stays visible in the top layer while the page fills the window", () => {
    control(1);
    const webview = document.createElement("div");
    render(<BrowserControlIndicator webContentsId={1} webviewRef={{ current: webview }} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);

    Object.defineProperty(document, "fullscreenElement", { value: webview, configurable: true });
    act(() => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    const statuses = screen.getAllByRole("status");
    expect(statuses).toHaveLength(2);
    const topLayer = statuses[1]?.parentElement;
    expect(topLayer?.hasAttribute("popover")).toBe(true);
    expect(topLayer?.hasAttribute("data-popover-open")).toBe(true);
    expect(statuses[1]?.textContent).toBe('Controlled by terminal "pnpm dev" · Stop');

    Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });
    act(() => {
      document.dispatchEvent(new Event("fullscreenchange"));
    });
    expect(screen.getAllByRole("status")).toHaveLength(1);
  });
});
