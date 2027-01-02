import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DockviewApi, DockviewPanelApi } from "dockview-react";

import { localServerId } from "@/api/local-server";
import { registerPanelFocus, resetPanelFocusRequest } from "@/lib/panel-focus";
import { canRenameActiveTab, renameActiveTab } from "@/lib/tab-rename";
import { HOME_LAYOUT_KEY } from "@/store/active-worktree";
import { setBrowserPageLoading } from "@/store/browser-pages";
import { setCenterApi } from "@/store/tools-bar";

import { BrowserTab } from "./browser-tab";
import { LayoutServerContext } from "./panel-context";
import { Tab, usePanelTitle } from "./tab";

type BrowserTabProps = React.ComponentProps<typeof BrowserTab>;

/** The layout a tab is in, which holds no panel of its own here: its server is the window's. */
const containerApi = { getPanel: () => undefined };

/** The parts of a dockview panel API the tab uses, with a working title. */
function fakePanelApi(initialTitle: string) {
  let title = initialTitle;
  const listeners = new Set<(event: { title: string }) => void>();
  const api = {
    id: "panel-1",
    close: jest.fn(),
    isMaximized: () => false,
    isActive: false,
    onDidActiveChange: () => ({ dispose: () => {} }),
    group: { panels: [] },
    get title() {
      return title;
    },
    setTitle: (next: string) => {
      title = next;
      for (const listener of listeners) listener({ title: next });
    },
    onDidTitleChange: (listener: (event: { title: string }) => void) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  };
  return api as unknown as DockviewPanelApi;
}

/** Render a tab inside a draggable `.dv-tab`, like dockview does. */
function renderTab(props: Partial<React.ComponentProps<typeof Tab>> = {}) {
  const api = fakePanelApi("notes.md");
  const result = render(
    <div className="dv-tab" draggable="true">
      <Tab api={api} icon={null} title="notes.md" {...props} />
    </div>,
  );
  const dvTab = result.container.querySelector<HTMLElement>(".dv-tab")!;
  return { ...result, api, dvTab };
}

function openContextMenu() {
  fireEvent.contextMenu(screen.getByText("notes.md"), { clientX: 10, clientY: 10 });
}

const getAnimationsDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, "getAnimations");
afterEach(() => {
  setCenterApi(null);
  if (getAnimationsDescriptor) {
    Object.defineProperty(Element.prototype, "getAnimations", getAnimationsDescriptor);
  } else {
    Reflect.deleteProperty(Element.prototype, "getAnimations");
  }
});

/** A tab header renders in its layout, which names the server holding its panel. */
function InWindowLayout({ children }: { children: React.ReactNode }) {
  return (
    <LayoutServerContext.Provider value={localServerId()}>{children}</LayoutServerContext.Provider>
  );
}

describe("BrowserTab", () => {
  test("clicking it returns focus to the panel's page", () => {
    const focusPage = jest.fn(() => true);
    const unregister = registerPanelFocus("panel-1", focusPage);
    const api = fakePanelApi("Example");
    render(<BrowserTab {...({ api, containerApi, params: {} } as unknown as BrowserTabProps)} />, {
      wrapper: InWindowLayout,
    });
    fireEvent.click(screen.getByText("Example"));
    expect(focusPage).toHaveBeenCalledTimes(1);
    unregister();
  });

  test("shows the favicon of the panel's params as dockview updates them", () => {
    const api = fakePanelApi("Example");
    const tab = (params: object) => (
      <BrowserTab {...({ api, containerApi, params } as unknown as BrowserTabProps)} />
    );
    const favicon = "https://example.com/favicon.ico";
    const { container, rerender } = render(
      tab({ url: "https://example.com/", faviconUrl: favicon }),
      { wrapper: InWindowLayout },
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe(favicon);

    // An in-page navigation updates only the URL; dockview passes the merged params.
    rerender(tab({ url: "https://example.com/#next", faviconUrl: favicon }));
    expect(container.querySelector("img")?.getAttribute("src")).toBe(favicon);

    rerender(tab({ url: "https://other.example/" }));
    expect(container.querySelector("img")).toBeNull();
  });

  test("marks a favicon as a page's, but not the globe or an incognito tab", () => {
    const api = fakePanelApi("Example");
    const badge = (params: object) => {
      const props = { api, containerApi, params } as unknown as BrowserTabProps;
      const { container, unmount } = render(<BrowserTab {...props} />, {
        wrapper: ({ children }) => (
          <LayoutServerContext value={localServerId()}>{children}</LayoutServerContext>
        ),
      });
      const found = container.querySelector('[data-kind="browser"]') !== null;
      unmount();
      return found;
    };
    const page = { url: "https://example.com/", faviconUrl: "https://example.com/favicon.ico" };
    expect(badge(page)).toBe(true);
    expect(badge({ url: page.url })).toBe(false);
    expect(badge({ ...page, incognito: true })).toBe(false);
  });

  test("shows a spinner instead of the favicon while its page loads", () => {
    const api = fakePanelApi("Example");
    const favicon = "https://example.com/favicon.ico";
    const params = { url: "https://example.com/", faviconUrl: favicon };
    render(<BrowserTab {...({ api, containerApi, params } as unknown as BrowserTabProps)} />, {
      wrapper: InWindowLayout,
    });
    act(() => setBrowserPageLoading("panel-1", true));
    expect(screen.getByLabelText("Loading")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
    act(() => setBrowserPageLoading("panel-1", false));
    expect(screen.queryByLabelText("Loading")).toBeNull();
    expect(document.querySelector("img")?.getAttribute("src")).toBe(favicon);
  });
});

describe("Tab rename", () => {
  test("is unavailable without onRename", async () => {
    renderTab();
    fireEvent.doubleClick(screen.getByText("notes.md"));
    expect(screen.queryByRole("textbox")).toBeNull();

    openContextMenu();
    await screen.findByText("Close");
    expect(screen.queryByText("Rename")).toBeNull();
  });

  test("double-clicking the title edits it inline and submits on Enter", async () => {
    const onRename = jest.fn();
    const { dvTab } = renderTab({ onRename, selectBaseName: true });

    fireEvent.doubleClick(screen.getByText("notes.md"));
    const input = screen.getByRole<HTMLInputElement>("textbox");
    expect(input.value).toBe("notes.md");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, "notes".length]);
    expect(dvTab.getAttribute("draggable")).toBe("false");

    fireEvent.change(input, { target: { value: "plan.md" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onRename).toHaveBeenCalledWith("plan.md");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(dvTab.getAttribute("draggable")).toBe("true");
  });

  test("keeps pointer events in the input away from dockview's native tab listeners", () => {
    const { dvTab } = renderTab({ onRename: jest.fn() });
    const reached: string[] = [];
    for (const type of ["pointerdown", "click"]) {
      dvTab.addEventListener(type, () => reached.push(type));
    }

    fireEvent.doubleClick(screen.getByText("notes.md"));
    const input = screen.getByRole("textbox");
    fireEvent.pointerDown(input, { shiftKey: true });
    fireEvent.click(input);
    expect(reached).toEqual([]);

    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.pointerDown(screen.getByText("notes.md"));
    expect(reached).toEqual(["pointerdown"]);
  });

  test("selects the whole title unless selectBaseName is set", () => {
    renderTab({ onRename: jest.fn() });
    fireEvent.doubleClick(screen.getByText("notes.md"));
    const input = screen.getByRole<HTMLInputElement>("textbox");
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, "notes.md".length]);
  });

  test("Escape cancels without renaming", () => {
    const onRename = jest.fn();
    renderTab({ onRename });

    fireEvent.doubleClick(screen.getByText("notes.md"));
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "plan.md" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByText("notes.md")).toBeDefined();
  });

  test("the context menu's Rename item keeps the input focused after the menu closes", async () => {
    // Base UI returns focus to the previously focused element once its exit animation ends.
    Object.defineProperty(Element.prototype, "getAnimations", {
      configurable: true,
      value: () => [{ finished: Bun.sleep(100) }],
    });
    const onRename = jest.fn();
    renderTab({ onRename });

    openContextMenu();
    fireEvent.click(await screen.findByText("Rename"));
    await Bun.sleep(200);

    const input = screen.getByRole("textbox");
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "plan.md" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("plan.md");
  });
});

describe("Rename Tab action", () => {
  const focusPanel = jest.fn(() => true);
  let unregisterFocus = () => {};
  beforeEach(() => {
    focusPanel.mockClear();
    unregisterFocus = registerPanelFocus("panel-1", focusPanel);
  });
  afterEach(() => {
    unregisterFocus();
    // The mock handlers move no DOM focus, so a request for them would otherwise stay waiting.
    resetPanelFocusRequest();
  });

  /**
   * A center dockview whose active panel is `panelId` (by default the rendered tab's, `panel-1`).
   * Returns the active group's element.
   */
  function activateTabPanel(panelId = "panel-1"): HTMLElement {
    const group = {
      activePanel: null as unknown,
      element: document.createElement("div"),
      api: { isMaximized: () => false, setActive() {}, location: { type: "grid" } },
    };
    const panel = {
      id: panelId,
      group,
      api: { setActive() {} },
      view: { content: { element: document.createElement("div") } },
    };
    group.activePanel = panel;
    setCenterApi(
      {
        activePanel: panel,
        groups: [group],
        getPanel: () => panel,
        hasMaximizedGroup: () => false,
      } as unknown as DockviewApi,
      HOME_LAYOUT_KEY,
    );
    return group.element;
  }

  test("edits the active tab's title inline, and Enter returns focus to the panel", async () => {
    const onRename = jest.fn();
    renderTab({ onRename });
    activateTabPanel();

    expect(canRenameActiveTab()).toBe(true);
    act(() => renameActiveTab());
    const input = screen.getByRole("textbox");
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: "plan.md" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("plan.md");
    await waitFor(() => expect(focusPanel).toHaveBeenCalledTimes(1));
  });

  test("is disabled when the active tab is not renameable", () => {
    renderTab();
    activateTabPanel();
    expect(canRenameActiveTab()).toBe(false);
  });

  test("renaming a background tab returns focus to the active panel, not the tab's", async () => {
    const focusActivePanel = jest.fn(() => true);
    const unregister = registerPanelFocus("panel-2", focusActivePanel);
    renderTab({ onRename: jest.fn() });
    activateTabPanel("panel-2");

    try {
      openContextMenu();
      fireEvent.click(await screen.findByText("Rename"));
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });

      await waitFor(() => expect(focusActivePanel).toHaveBeenCalledTimes(1));
      expect(focusPanel).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  test("Escape cancels and returns focus to the panel", async () => {
    const onRename = jest.fn();
    renderTab({ onRename });
    activateTabPanel();

    act(() => renameActiveTab());
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });

    expect(onRename).not.toHaveBeenCalled();
    await waitFor(() => expect(focusPanel).toHaveBeenCalledTimes(1));
  });

  test("leaves focus alone when the rename ends on blur", async () => {
    renderTab({ onRename: jest.fn() });
    activateTabPanel();

    act(() => renameActiveTab());
    await Bun.sleep(10);
    fireEvent.blur(screen.getByRole("textbox"));
    await Bun.sleep(100);

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(focusPanel).not.toHaveBeenCalled();
  });

  test("cancels when the input can't take focus (behind a modal dialog)", async () => {
    const onRename = jest.fn();
    renderTab({ onRename });
    activateTabPanel();
    const focus = jest.spyOn(HTMLInputElement.prototype, "focus").mockImplementation(() => {});

    try {
      act(() => renameActiveTab());
      // A boolean, not the element: printing a failed match (the input and its fiber) blocks the
      // event loop for seconds on a loaded runner, delaying the cancel past waitFor's timeout.
      await waitFor(() => expect(screen.queryByRole("textbox") === null).toBe(true));
    } finally {
      focus.mockRestore();
    }
    expect(onRename).not.toHaveBeenCalled();
  });
});

describe("usePanelTitle", () => {
  function Title({ api }: { api: DockviewPanelApi }) {
    return <span>{usePanelTitle(api)}</span>;
  }

  test("re-renders when the panel title changes", () => {
    const api = fakePanelApi("Terminal");
    render(<Title api={api} />);
    expect(screen.getByText("Terminal")).toBeDefined();

    act(() => api.setTitle("server"));
    expect(screen.getByText("server")).toBeDefined();
  });
});
