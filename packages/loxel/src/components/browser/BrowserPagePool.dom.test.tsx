import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { DockviewPanelApi } from "dockview-react";

import { localRef } from "@/api/local-server";
import { layoutKeyOf } from "@/store/active-worktree";
import {
  attachBrowserPage,
  closeBrowserPage,
  openIncognitoTab,
  useBrowserPages,
} from "@/store/browser-pages";
import { stubElectronAPI } from "@/test/electron-api-stub";

// BrowserPanel renders its webview only in Electron (read once, at import).
Object.defineProperty(navigator, "userAgent", {
  value: "Mozilla/5.0 Electron/44",
  configurable: true,
});

let notifyWebviewFocused = () => {};
const offWebviewFocused = mock(() => {});
window.electronAPI = stubElectronAPI({
  onWebviewFocused: (callback) => {
    notifyWebviewFocused = callback;
    return offWebviewFocused;
  },
});

const { BrowserPagePool, BrowserPageSlot } = await import("./BrowserPagePool");

const disposable = { dispose: () => {} };

/** Tells the page that dockview changed its panel's visibility. */
let reportVisibility = () => {};

/** A browser panel's api, activated or not, recording `setActive` calls. */
function fakePanelApi(activated: boolean) {
  const setActive = mock(() => {
    Object.assign(api, { isActive: true, isGroupActive: true });
  });
  const group = document.createElement("div");
  group.innerHTML = '<div class="dv-content-container"></div>';
  const api = {
    id: "browser-test",
    group: { id: "g0001", element: group },
    renderer: "onlyWhenVisible",
    isVisible: true,
    isActive: activated,
    isGroupActive: activated,
    setActive,
    onDidActiveChange: () => disposable,
    onDidActiveGroupChange: () => disposable,
    onDidGroupChange: () => disposable,
    onDidVisibilityChange: (listener: () => void) => {
      reportVisibility = listener;
      return disposable;
    },
    updateParameters: () => {},
    setTitle: () => {},
  } as unknown as DockviewPanelApi;
  return { api, setActive };
}

/** Render the pool with one page shown over a slot, and an element outside it. */
function renderPage({ activated = false } = {}) {
  const panel = fakePanelApi(activated);
  const slot = document.createElement("div");
  document.body.append(slot);
  act(() =>
    attachBrowserPage(panel.api.id, {
      layoutKey: layoutKeyOf(localRef("/repo")),
      url: "about:blank",
      slot: { element: slot, api: panel.api },
    }),
  );
  const view = render(
    <>
      <button type="button">Elsewhere</button>
      <BrowserPagePool />
    </>,
  );
  const webview = document.querySelector<HTMLElement>("webview")!;
  webview.tabIndex = 0;
  const elsewhere = view.getByText("Elsewhere");
  return { ...view, panel, webview, elsewhere, slot };
}

/**
 * In Electron, focus moving into a <webview> fires no focus event in the window; happy-dom fires
 * one at the element. Swallow it before the page's host sees it.
 */
function swallowWebviewFocusEvents(event: FocusEvent) {
  if (event.target instanceof HTMLElement && event.target.tagName === "WEBVIEW") {
    event.stopImmediatePropagation();
  }
}

/** Let timers queued so far run (the window blur's check of the active element). */
const nextTick = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

beforeEach(() => {
  offWebviewFocused.mockClear();
  notifyWebviewFocused = () => {};
  window.addEventListener("focus", swallowWebviewFocusEvents, true);
});

afterEach(() => {
  window.removeEventListener("focus", swallowWebviewFocusEvents, true);
  cleanup();
  useBrowserPages.setState({ pages: {} });
  document.body.replaceChildren();
});

describe("BrowserPagePool focus", () => {
  test("focus in the page's toolbar activates its panel", () => {
    const { panel, getByRole } = renderPage();

    // Hidden to the accessibility tree: the slot has no size here, so the page isn't shown.
    getByRole("textbox", { hidden: true }).focus();

    expect(panel.setActive).toHaveBeenCalledTimes(1);
  });

  test("a click in the page, which only blurs the window, activates its panel", async () => {
    const { panel, elsewhere, webview } = renderPage();
    elsewhere.focus();

    webview.focus();
    fireEvent.blur(window);

    await waitFor(() => expect(panel.setActive).toHaveBeenCalledTimes(1));
  });

  test("a click in the page from another page or app, which main reports, activates it", () => {
    const { panel, webview } = renderPage();

    // The window has no focus left to lose: no blur, only the main process's report.
    webview.focus();
    act(() => notifyWebviewFocused());

    expect(panel.setActive).toHaveBeenCalledTimes(1);
  });

  test("a window blur with focus outside the page activates nothing", async () => {
    const { panel, elsewhere } = renderPage();
    elsewhere.focus();

    fireEvent.blur(window);
    await nextTick();

    expect(panel.setActive).not.toHaveBeenCalled();
  });

  test("an already activated panel is not activated again", () => {
    const { panel, webview } = renderPage({ activated: true });

    webview.focus();
    act(() => notifyWebviewFocused());

    expect(panel.setActive).not.toHaveBeenCalled();
  });

  test("unmounting stops listening for the page's focus", async () => {
    const { panel, webview, unmount } = renderPage();

    unmount();
    expect(offWebviewFocused).toHaveBeenCalled();
    document.body.append(webview);
    webview.focus();
    fireEvent.blur(window);
    await nextTick();

    expect(panel.setActive).not.toHaveBeenCalled();
  });
});

describe("an incognito tab's slot", () => {
  const slotApi = () => {
    const close = mock(() => {});
    const api = { ...fakePanelApi(false).api, id: "browser-incognito", close };
    return { api: api as unknown as DockviewPanelApi, close };
  };

  test("loads the page kept in memory, not the placeholder's empty URL", () => {
    openIncognitoTab("browser-incognito", layoutKeyOf(localRef("/repo")), "https://kept.test/");
    const { api, close } = slotApi();
    render(<BrowserPageSlot url="" incognito panelApi={api} />);
    expect(useBrowserPages.getState().pages["browser-incognito"]).toMatchObject({
      initialUrl: "https://kept.test/",
      incognito: true,
    });
    expect(close).not.toHaveBeenCalled();
    closeBrowserPage("browser-incognito");
  });

  test("closes a placeholder with no page kept in memory, as after a restart", async () => {
    const { api, close } = slotApi();
    render(<BrowserPageSlot url="" incognito panelApi={api} />);
    await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    expect(useBrowserPages.getState().pages["browser-incognito"]).toBeUndefined();
  });
});

test("a page dockview hides is hidden at once, though its slot still has its size", () => {
  const { panel, webview, slot } = renderPage();
  const host = webview.closest<HTMLElement>("[data-panel-owner]")!;
  slot.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
  slot.checkVisibility = () => true;
  reportVisibility();
  expect(host.style.visibility).toBe("");

  // As when saving the layout maximizes another group again
  Object.assign(panel.api, { isVisible: false });
  reportVisibility();
  expect(host.style.visibility).toBe("hidden");
});
