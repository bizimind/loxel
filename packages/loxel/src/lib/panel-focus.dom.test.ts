import { afterEach, beforeEach, describe, expect, jest, mock, spyOn, test } from "bun:test";

import {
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

describe("a panel landed on by keyboard", () => {
  test("takes focus in its content, not on a header control", () => {
    const content = document.createElement("div");
    const header = document.createElement("div");
    header.setAttribute("data-panel-header", "");
    const close = document.createElement("button");
    header.append(close);
    const row = document.createElement("button");
    content.append(header, row);
    document.body.append(content);

    requestPanelFocus("no-handler-panel", content, { visible: true });

    expect(document.activeElement).toBe(row);
    content.remove();
  });
});
