import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { type DockviewApi, DockviewComponent, type IDockviewPanel } from "dockview-react";

import { cardOf, contentHostProps, trackHost } from "./panel-content-layer";

let dockview: DockviewComponent;
let api: DockviewApi;
let stop: () => void = () => {};

/** The observers' callbacks by the element each observes, run by hand: the test DOM has no layout. */
const observed = new Map<Element, () => void>();
const originalResizeObserver = globalThis.ResizeObserver;

const cardOfPanel = (panel: IDockviewPanel) => cardOf(panel.group.element)!;

function layOut(panel: IDockviewPanel, box: [number, number, number, number]) {
  cardOfPanel(panel).getBoundingClientRect = () => new DOMRect(...box);
}

const boxOf = (host: HTMLElement) =>
  [host.style.left, host.style.top, host.style.width, host.style.height].join(" ").trim();
const anchorOf = (element: HTMLElement) => element.style.getPropertyValue("anchor-name");
const pinnedTo = (host: HTMLElement) => host.style.getPropertyValue("position-anchor");

beforeEach(() => {
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(element: Element) {
      observed.set(element, () => this.callback([], this));
    }
    unobserve(element: Element) {
      observed.delete(element);
    }
    disconnect() {
      observed.clear();
    }
  };
  const root = document.createElement("div");
  document.body.append(root);
  dockview = new DockviewComponent(root, {
    createComponent: () => ({ element: document.createElement("div"), init() {} }),
  });
  dockview.layout(1000, 500);
  api = dockview.api;
});

afterEach(() => {
  stop();
  dockview.dispose();
  document.body.replaceChildren();
  observed.clear();
  globalThis.ResizeObserver = originalResizeObserver;
});

describe("trackHost", () => {
  test("pins a host to its panel's card, and to the next one when the panel changes group", () => {
    const a = api.addPanel({ id: "a", component: "c" });
    const b = api.addPanel({ id: "b", component: "c", position: { direction: "right" } });
    const host = document.createElement("div");
    stop = trackHost(a.api, host);
    const first = pinnedTo(host);
    expect(first).not.toBe("");
    expect(first).toBe(anchorOf(cardOfPanel(a)));

    a.api.moveTo({ group: b.group, position: "center" });

    expect(pinnedTo(host)).toBe(anchorOf(cardOfPanel(b)));
    expect(pinnedTo(host)).not.toBe(first);
  });

  test("a host that keeps its size holds its box while its card has none, then follows it again", () => {
    const a = api.addPanel({ id: "a", component: "c" });
    layOut(a, [10, 20, 300, 400]);
    const host = document.createElement("div");
    stop = trackHost(a.api, host, { keepsSize: true });
    const anchor = pinnedTo(host);
    expect(anchor).not.toBe("");

    // Another group is maximized
    layOut(a, [0, 0, 0, 400]);
    observed.get(cardOfPanel(a))!();
    expect(pinnedTo(host)).toBe("");
    expect(boxOf(host)).toBe("10px 20px 300px 400px");

    layOut(a, [10, 20, 500, 400]);
    observed.get(cardOfPanel(a))!();
    expect(pinnedTo(host)).toBe(anchor);
    expect(boxOf(host)).toBe("");
  });

  test("a host that keeps its size holds its last box once its layout is gone", () => {
    const a = api.addPanel({ id: "a", component: "c" });
    layOut(a, [10, 20, 300, 400]);
    const host = document.createElement("div");
    const stopTracking = trackHost(a.api, host, { keepsSize: true });

    dockview.element.remove();
    stopTracking();

    expect(boxOf(host)).toBe("10px 20px 300px 400px");
  });
});

test("a content host takes focus itself, so a press on nothing focusable in it activates its panel", () => {
  expect(contentHostProps("p").tabIndex).toBe(-1);
});
