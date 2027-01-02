import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";

import {
  dropRequestIfLeft,
  notifyPanelReady,
  registerPanelFocus,
  requestPanelFocus,
  resetPanelFocusRequest,
} from "./panel-focus";

/** A panel's content element holding a widget, and a button outside it where focus starts. */
function setup() {
  const elsewhere = document.createElement("button");
  elsewhere.textContent = "Elsewhere";
  const content = document.createElement("div");
  const widget = document.createElement("textarea");
  content.append(widget);
  document.body.append(elsewhere, content);
  elsewhere.focus();
  return { elsewhere, content, widget };
}

/** Frames queued by the code under test, run on demand. */
let frames: FrameRequestCallback[] = [];
const runFrames = () => {
  const queued = frames;
  frames = [];
  for (const frame of queued) frame(0);
};

let unregister: (() => void) | undefined;

beforeEach(() => {
  frames = [];
  spyOn(globalThis, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
});

afterEach(() => {
  unregister?.();
  unregister = undefined;
  resetPanelFocusRequest();
  mock.restore();
  document.body.replaceChildren();
});

describe("requestPanelFocus", () => {
  test("focuses the widget at once through the panel's handler", () => {
    const { content, widget } = setup();
    unregister = registerPanelFocus("p", () => {
      widget.focus();
      return true;
    });

    requestPanelFocus("p", content);

    expect(document.activeElement).toBe(widget);
  });

  test("waits on the content while the widget can't take focus, then completes when it's ready", () => {
    const { content, widget } = setup();
    let ready = false;
    unregister = registerPanelFocus("p", () => {
      if (ready) widget.focus();
      return ready;
    });

    requestPanelFocus("p", content);
    expect(document.activeElement).toBe(content);

    ready = true;
    notifyPanelReady("p");
    expect(document.activeElement).toBe(widget);
  });

  test("completes when the panel registers its handler after the request (a new panel)", () => {
    const { content, widget } = setup();
    // Not rendered yet when the panel is added.
    widget.remove();

    requestPanelFocus("p", content);
    expect(document.activeElement).toBe(content);

    content.append(widget);
    unregister = registerPanelFocus("p", () => {
      widget.focus();
      return true;
    });
    expect(document.activeElement).toBe(widget);
  });

  test("leaves focus already inside the panel where it is", () => {
    const { content } = setup();
    const toolbarButton = document.createElement("button");
    content.append(toolbarButton);
    toolbarButton.focus();
    const handler = jest.fn(() => true);
    unregister = registerPanelFocus("p", handler);

    requestPanelFocus("p", content);

    expect(handler).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(toolbarButton);
  });

  test("the user pressing elsewhere drops a waiting request", () => {
    const { content, widget, elsewhere } = setup();
    let ready = false;
    unregister = registerPanelFocus("p", () => {
      if (ready) widget.focus();
      return ready;
    });

    requestPanelFocus("p", content);
    elsewhere.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    elsewhere.focus();
    ready = true;
    notifyPanelReady("p");

    expect(document.activeElement).toBe(elsewhere);
  });

  test("focus moved by code (a dialog handing it back as it closes) keeps a waiting request", () => {
    const { content, widget, elsewhere } = setup();
    let ready = false;
    unregister = registerPanelFocus("p", () => {
      if (ready) widget.focus();
      return ready;
    });

    requestPanelFocus("p", content);
    elsewhere.focus();
    ready = true;
    notifyPanelReady("p");

    expect(document.activeElement).toBe(widget);
  });

  /** A request for a panel whose widget is still loading; `load` finishes it. */
  function requestSlowPanel() {
    const dom = setup();
    let ready = false;
    unregister = registerPanelFocus("p", () => {
      if (ready) dom.widget.focus();
      return ready;
    });
    requestPanelFocus("p", dom.content);
    const load = () => {
      ready = true;
      notifyPanelReady("p");
    };
    return { ...dom, load };
  }
  const press = () =>
    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));

  test("waits in the panel again after a dialog closing moved focus off it, so a key keeps it", () => {
    const { content, widget, elsewhere, load } = requestSlowPanel();
    elsewhere.focus();
    runFrames();
    expect(document.activeElement).toBe(content);

    press();
    load();
    expect(document.activeElement).toBe(widget);
  });

  test("an open dialog keeps its focus until it closes", () => {
    const { content } = requestSlowPanel();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const input = document.createElement("input");
    dialog.append(input);
    document.body.append(dialog);
    input.focus();
    runFrames();
    expect(document.activeElement).toBe(input);

    dialog.remove();
    runFrames();
    expect(document.activeElement).toBe(content);
  });

  test("focus the user moved with a key pressed in the waiting panel is left where it went", () => {
    const { elsewhere } = requestSlowPanel();
    press();
    elsewhere.focus();
    runFrames();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("keyboard navigation off the waiting panel drops its request", () => {
    const { elsewhere, load } = requestSlowPanel();
    press();
    elsewhere.focus();
    dropRequestIfLeft();
    load();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("focus in what the panel shows outside its content (data-panel-owner) is the panel's", () => {
    const { content } = setup();
    const page = document.createElement("div");
    page.setAttribute("data-panel-owner", "p");
    const webview = document.createElement("button");
    page.append(webview);
    document.body.append(page);
    unregister = registerPanelFocus("p", () => {
      webview.focus();
      return true;
    });

    requestPanelFocus("p", content);
    expect(document.activeElement).toBe(webview);

    // Complete: a later readiness report focuses nothing else.
    content.querySelector("textarea")!.focus();
    webview.focus();
    notifyPanelReady("p");
    expect(document.activeElement).toBe(webview);
  });

  test("a panel without a handler gets its element marked for autofocus", () => {
    const { content } = setup();
    const marked = document.createElement("button");
    marked.setAttribute("data-panel-autofocus", "");
    content.append(marked);

    requestPanelFocus("p", content, { visible: true });

    expect(document.activeElement).toBe(marked);
  });

  test("a panel without a handler or a marked element gets its first tabbable element", () => {
    const { content, widget } = setup();

    requestPanelFocus("p", content, { visible: true });

    expect(document.activeElement).toBe(widget);
  });

  test("a panel whose content is in a host outside dockview gets the host's first tabbable element", () => {
    const { elsewhere } = setup();
    // The panel's element in dockview is empty; its content is in its host
    const slot = document.createElement("div");
    const host = document.createElement("div");
    host.setAttribute("data-panel-owner", "p");
    const control = document.createElement("button");
    host.append(control);
    document.body.append(slot, host);
    elsewhere.focus();

    requestPanelFocus("p", slot, { visible: true });

    expect(document.activeElement).toBe(control);
  });

  test("waits in the panel's host, not its empty element in dockview, until its widget is ready", () => {
    const { elsewhere } = setup();
    const slot = document.createElement("div");
    const host = document.createElement("div");
    host.setAttribute("data-panel-owner", "p");
    const widget = document.createElement("textarea");
    widget.disabled = true;
    host.append(widget);
    document.body.append(slot, host);
    elsewhere.focus();
    unregister = registerPanelFocus("p", () => {
      widget.focus();
      return document.activeElement === widget;
    });

    requestPanelFocus("p", slot);
    expect(document.activeElement).toBe(host);

    widget.disabled = false;
    notifyPanelReady("p");
    expect(document.activeElement).toBe(widget);
  });

  test("tries again a frame later, for a tab that is only shown then", () => {
    const { content, widget } = setup();
    widget.disabled = true;
    unregister = registerPanelFocus("p", () => {
      widget.focus();
      return true;
    });

    requestPanelFocus("p", content);
    expect(document.activeElement).not.toBe(widget);

    widget.disabled = false;
    runFrames();
    expect(document.activeElement).toBe(widget);
  });

  test("the latest request wins over one still waiting", () => {
    const first = setup();
    const second = document.createElement("div");
    const secondWidget = document.createElement("input");
    second.append(secondWidget);
    document.body.append(second);
    let ready = false;
    unregister = registerPanelFocus("p", () => {
      if (ready) first.widget.focus();
      return ready;
    });

    requestPanelFocus("p", first.content);
    requestPanelFocus("q", second, { visible: true });
    ready = true;
    notifyPanelReady("p");

    expect(document.activeElement).toBe(secondWidget);
  });
});
