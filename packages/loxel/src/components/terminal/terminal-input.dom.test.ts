import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import type { ViewCommand } from "@/terminal-renderer/renderer-client";
import type { ScreenModes } from "@/terminal-screen/screen-model";

import { TerminalInput } from "./terminal-input";

const MODES: ScreenModes = {
  isAlternate: false,
  applicationCursorKeys: false,
  bracketedPaste: false,
  reportsFocus: false,
  mouseTracking: "none",
  mouseEncoding: "default",
  isCursorHidden: false,
  cursorStyle: null,
  cursorBlink: null,
} as ScreenModes;

let sent = "";
let commands: ViewCommand[] = [];
let modes: ScreenModes = MODES;
let selection: string | null = null;
let input: TerminalInput;
let container: HTMLElement;
let textarea: HTMLTextAreaElement;
let composition: HTMLElement;

beforeEach(() => {
  [sent, commands, modes, selection] = ["", [], MODES, null];
  container = document.createElement("div");
  textarea = document.createElement("textarea");
  composition = document.createElement("div");
  container.append(textarea, composition);
  document.body.append(container);
  input = new TerminalInput({
    container,
    textarea,
    composition,
    cell: () => ({ width: 10, height: 20 }),
    state: () => ({ cols: 80, rows: 24, modes, cursor: { column: 4, row: 2 }, isAtBottom: true }),
    send: (data) => void (sent += data),
    command: (command) => void commands.push(command),
    selection: () => selection,
    clickLink: () => false,
  });
  textarea.focus();
  commands = [];
});
afterEach(() => {
  input.dispose();
  container.remove();
});

/** Press a key as browsers do: the press itself follows when the key makes text. */
function press(key: string, keyCode: number, held: Partial<KeyboardEventInit> = {}): void {
  const init = { key, bubbles: true, cancelable: true, composed: true, ...held };
  const event = (type: string, codes: object) =>
    Object.defineProperties(
      new KeyboardEvent(type, init),
      Object.fromEntries(Object.entries(codes).map(([name, value]) => [name, { value }])),
    );
  const isTaken = !textarea.dispatchEvent(event("keydown", { keyCode, charCode: 0 }));
  if (!isTaken && key.length === 1) {
    const charCode = key.charCodeAt(0);
    textarea.dispatchEvent(event("keypress", { keyCode: charCode, charCode }));
  }
  textarea.dispatchEvent(event("keyup", { keyCode, charCode: 0 }));
}
const compose = (type: "start" | "update" | "end", data: string) => {
  const event = new Event(`composition${type}`, { bubbles: true });
  textarea.dispatchEvent(Object.defineProperty(event, "data", { value: data }));
};
/** What was put off until after the event. */
const afterEvents = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
const clipboardEvent = (type: string, text = "") => {
  const clipboardData = new DataTransfer();
  if (text) clipboardData.setData("text/plain", text);
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: clipboardData });
  return { event, clipboardData };
};
const pointer = (type: string, x: number, y: number, init: MouseEventInit = {}) =>
  container.dispatchEvent(
    new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true, ...init }),
  );

describe("keys", () => {
  test("text and editing keys reach the program once", () => {
    press("l", 76);
    press("S", 83, { shiftKey: true });
    press("Enter", 13);
    press("Backspace", 8);
    press("c", 67, { ctrlKey: true });
    expect(sent).toBe("lS\r\x7f\x03");
    expect(commands).toContainEqual({ type: "typed" });
  });

  test("arrows follow the program's cursor mode", () => {
    press("ArrowUp", 38);
    modes = { ...MODES, applicationCursorKeys: true };
    press("ArrowUp", 38);
    expect(sent).toBe("\x1b[A\x1bOA");
  });

  test("Loxel's own keys act on the terminal, not the program", () => {
    press("k", 75, { metaKey: true });
    press("ArrowUp", 38, { metaKey: true });
    press("PageUp", 33, { shiftKey: true });
    expect(sent).toBe("");
    expect(commands).toEqual([
      { type: "clear" },
      { type: "scroll", to: "top" },
      { type: "scroll", to: -23 },
    ]);
    press("Enter", 13, { shiftKey: true });
    expect(sent).toBe("\x1b\r");
  });
});

describe("input methods", () => {
  test("a dead key sends only the letter it makes", () => {
    press("Dead", 229);
    press("é", 69);
    expect(sent).toBe("é");
  });

  test("a composed word is shown at the cursor, and sent once it is final", async () => {
    compose("start", "");
    textarea.value = "にほん";
    compose("update", "にほん");
    expect(composition.hidden).toBe(false);
    expect(composition.textContent).toBe("にほん");
    expect(composition.style.transform).toBe("translate(40px, 40px)");
    await afterEvents();
    expect(sent).toBe("");
    textarea.value = "日本";
    compose("end", "日本");
    await afterEvents();
    expect(sent).toBe("日本");
    expect(composition.hidden).toBe(true);
  });

  test("another key ends a composition, whose text goes first", async () => {
    compose("start", "");
    textarea.value = "한";
    compose("update", "한");
    await afterEvents();
    press("Enter", 13);
    expect(sent).toBe("한\r");
  });
});

describe("the clipboard", () => {
  test("a paste sends its lines, marked when the program asked for that", () => {
    textarea.dispatchEvent(clipboardEvent("paste", "one\ntwo").event);
    expect(sent).toBe("one\rtwo");
    sent = "";
    modes = { ...MODES, bracketedPaste: true };
    textarea.dispatchEvent(clipboardEvent("paste", "one\x1b[20\x1b[201~1~two").event);
    expect(sent).toBe("\x1b[200~one\u241b[20\u241b[201~1~two\x1b[201~");
  });

  test("copying takes the selection, and nothing without one", () => {
    const empty = clipboardEvent("copy");
    textarea.dispatchEvent(empty.event);
    expect(empty.event.defaultPrevented).toBe(false);
    selection = "picked";
    const full = clipboardEvent("copy");
    textarea.dispatchEvent(full.event);
    expect(full.clipboardData.getData("text/plain")).toBe("picked");
  });
});

describe("the mouse", () => {
  test("selects by characters, words and lines, and as a block", () => {
    pointer("mousedown", 15, 25, { detail: 1 });
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 55, clientY: 25 }));
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 55, clientY: 25 }));
    pointer("mousedown", 15, 25, { detail: 2 });
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 15, clientY: 25 }));
    pointer("mousedown", 15, 25, { detail: 1, altKey: true });
    const selects = commands.filter((command) => command.type === "select");
    expect(selects.map(({ action, clicks, isBlock }) => [action, clicks, isBlock])).toEqual([
      ["start", 1, false],
      ["extend", 1, false],
      ["end", 1, false],
      ["start", 2, false],
      ["end", 2, false],
      ["start", 1, true],
    ]);
  });

  test("goes to a program that tracks it", () => {
    modes = { ...MODES, mouseTracking: "drag", mouseEncoding: "sgr" };
    pointer("mousedown", 15, 25, { button: 0, buttons: 1 });
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 35, clientY: 45, buttons: 1 }));
    window.dispatchEvent(new MouseEvent("mouseup", { clientX: 35, clientY: 45, button: 0 }));
    expect(sent).toBe("\x1b[<0;2;2M\x1b[<32;4;3M\x1b[<0;4;3m");
    expect(commands.some(({ type }) => type === "select")).toBe(false);
  });

  test("the wheel scrolls, and in a full-screen program moves its cursor", () => {
    const wheel = (deltaY: number) =>
      container.dispatchEvent(new WheelEvent("wheel", { deltaY, cancelable: true }));
    wheel(-160);
    expect(commands.at(-1)).toEqual({ type: "scroll-pixels", by: -200 });
    modes = { ...MODES, isAlternate: true };
    wheel(-160);
    wheel(160);
    expect(sent).toBe("\x1b[A\x1b[B");
  });
});

test("the program hears of the focus once it asks", () => {
  textarea.blur();
  expect(sent).toBe("");
  modes = { ...MODES, reportsFocus: true };
  textarea.focus();
  textarea.blur();
  expect(sent).toBe("\x1b[I\x1b[O");
});
