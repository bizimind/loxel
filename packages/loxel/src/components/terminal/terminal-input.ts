/**
 * Takes the user's input for a terminal drawn by the render worker, on the main thread, where the
 * keyboard, input methods, the mouse and the clipboard are. Keys go to a hidden textarea, as in
 * xterm.js, whose handling of keys and of input methods this follows.
 */
import type { ViewCommand } from "@/terminal-renderer/renderer-client";
import type { ViewState } from "@/terminal-renderer/renderer-messages";
import { evaluateKeyboardEvent } from "@/terminal-renderer/xterm/keyboard";
import type { ScreenModes } from "@/terminal-screen/screen-model";

import { encodeMouse, type MouseAction } from "./mouse-report";
import { terminalShortcut } from "./terminal-keys";

const IS_MAC = navigator.platform.startsWith("Mac");
const IS_WINDOWS = navigator.platform.startsWith("Win");
const COMPOSING_KEYS = new Set(["CapsLock", "Process", "Shift", "Control", "Alt"]);
/** A turn of the wheel this small is a trackpad's, whose many events add up. */
const TRACKPAD_LINES = 50;
const TRACKPAD_SHARE = 0.3;
/** What one notch of a wheel scrolls by, in CSS pixels, and how much faster with Option or Alt. */
const WHEEL_STEP = 50;
const FAST_WHEEL = 5;
/** How long a press with Option or Alt may last to be a click that moves the cursor. */
const MOVE_CURSOR_MS = 500;

export interface TerminalInputOptions {
  /** Holds the canvas at its top left corner. */
  container: HTMLElement;
  textarea: HTMLTextAreaElement;
  /** Shows what an input method composes, at the cursor. */
  composition: HTMLElement;
  /** The size of a cell in CSS pixels. */
  cell: () => { width: number; height: number };
  /** Null until the first screen. */
  state: () => ViewState | null;
  /** Send bytes to the program. */
  send: (data: string) => void;
  command: (command: ViewCommand) => void;
  /** The text to copy, or null when nothing is selected. */
  selection: () => string | null;
  /** Click on a link, if the pointer is on one; whether it was. */
  clickLink: (event: MouseEvent) => boolean;
}

export class TerminalInput {
  private readonly aborter = new AbortController();
  private isComposing = false;
  private isSendingComposition = false;
  private composed = { start: 0, end: 0 };
  /** What was sent of a composition before it ended. */
  private sentEarly = "";
  private hasPendingDeadKey = false;
  private isKeyDown = false;
  /** Whether the last key pressed repeats. */
  private isKeyHeld = false;
  private wasPressHandled = false;
  /** Turns of the wheel too small for a line, for the program and for scrolling. */
  private partialSteps = 0;
  private partialLines = 0;
  /** The clicks of the selection being dragged, or 0. */
  private selecting = 0;
  /** Whether the button held down was reported to the program. */
  private isReporting = false;
  private pressedAt: { x: number; y: number; time: number } | null = null;

  constructor(private readonly options: TerminalInputOptions) {
    const { container, textarea } = options;
    const { signal } = this.aborter;
    const capture = { capture: true, signal };
    textarea.addEventListener("keydown", (event) => this.onKeyDown(event), capture);
    textarea.addEventListener("keypress", (event) => this.onKeyPress(event), capture);
    textarea.addEventListener("keyup", (event) => this.onKeyUp(event), capture);
    textarea.addEventListener("input", (event) => this.onInput(event as InputEvent), capture);
    textarea.addEventListener("compositionstart", () => this.onCompositionStart(), { signal });
    textarea.addEventListener("compositionupdate", ({ data }) => this.onCompositionUpdate(data), {
      signal,
    });
    textarea.addEventListener("compositionend", () => this.finishComposition(true), { signal });
    textarea.addEventListener("focus", () => this.onFocus(true), { signal });
    textarea.addEventListener("blur", () => this.onFocus(false), { signal });
    container.addEventListener("copy", (event) => this.onCopy(event), { signal });
    container.addEventListener("paste", (event) => this.onPaste(event), { signal });
    container.addEventListener("mousedown", (event) => this.onMouseDown(event), { signal });
    container.addEventListener("mousemove", (event) => this.onMouseMove(event), { signal });
    container.addEventListener("mouseleave", () => this.hover(null), { signal });
    container.addEventListener("contextmenu", (event) => this.onContextMenu(event), { signal });
    container.addEventListener("wheel", (event) => this.onWheel(event), { signal, passive: false });
    // A drag goes on outside of the terminal.
    window.addEventListener("mousemove", (event) => this.onDrag(event), { signal });
    window.addEventListener("mouseup", (event) => this.onMouseUp(event), { signal });
  }

  dispose(): void {
    this.aborter.abort();
  }

  private get modes(): ScreenModes | null {
    return this.options.state()?.modes ?? null;
  }

  /** The user typed `data`: send it, and show where it goes. */
  private type(data: string): void {
    if (data === "") return;
    this.options.send(data);
    this.options.command({ type: "typed" });
  }

  /** The program just asked to hear of the focus, which it is told at once. */
  reportFocus(): void {
    const isFocused = document.activeElement === this.options.textarea;
    if (this.modes?.reportsFocus) this.options.send(isFocused ? "\x1b[I" : "\x1b[O");
  }

  private onFocus(isFocused: boolean): void {
    this.options.command({ type: "focus", isFocused });
    if (this.modes?.reportsFocus) this.options.send(isFocused ? "\x1b[I" : "\x1b[O");
    if (!isFocused) this.options.textarea.value = "";
  }

  // --- Keys

  private onKeyDown(event: KeyboardEvent): void {
    if (opensAtCursor(event, this.isKeyHeld)) this.placeAtCursor();
    this.isKeyHeld = event.repeat;
    this.isKeyDown = true;
    this.wasPressHandled = false;
    const { command } = this.options;
    const shortcut = terminalShortcut(event);
    if (shortcut) {
      if (shortcut.type === "send") this.options.send(shortcut.data);
      else if (shortcut.type === "clear") command({ type: "clear" });
      else if (shortcut.type === "scroll-to-top") command({ type: "scroll", to: "top" });
      else if (shortcut.type === "scroll-to-bottom") command({ type: "scroll", to: "bottom" });
      return;
    }
    // Option is Meta here, not the start of a composed character.
    const isMeta = IS_MAC && event.altKey;
    if (!isMeta && !this.passesComposition(event)) return;
    if (!isMeta && (event.key === "Dead" || event.key === "AltGraph"))
      this.hasPendingDeadKey = true;

    const isApplication = this.modes?.applicationCursorKeys ?? false;
    const result = evaluateKeyboardEvent(event, isApplication, IS_MAC, true);
    if (result.type === "page-up" || result.type === "page-down") {
      const page = (this.options.state()?.rows ?? 2) - 1;
      command({ type: "scroll", to: result.type === "page-up" ? -page : page });
      cancel(event);
      return;
    }
    if (result.type === "select-all") command({ type: "select-all" });
    if (isThirdLevel(event)) return;
    if (result.cancel) cancel(event);
    if (!result.key) return;
    // Capitals wait for the key press: with caps lock on, macOS input methods still change them.
    const isPlain = !event.ctrlKey && !event.altKey && !event.metaKey;
    if (isPlain && /^[A-Z]$/.test(event.key)) return;
    if (this.hasPendingDeadKey) {
      this.hasPendingDeadKey = false;
      return;
    }
    if (result.key === "\x03" || result.key === "\r") this.options.textarea.value = "";
    this.type(result.key);
    cancel(event);
  }

  private onKeyPress(event: KeyboardEvent): void {
    this.wasPressHandled = false;
    if (terminalShortcut(event)) return;
    event.preventDefault();
    const hasModifier = event.altKey || event.ctrlKey || event.metaKey;
    if (!event.charCode || (hasModifier && !isThirdLevel(event))) return;
    this.type(String.fromCharCode(event.charCode));
    this.wasPressHandled = true;
    this.hasPendingDeadKey = false;
  }

  private onKeyUp(event: KeyboardEvent): void {
    this.isKeyDown = false;
    if (!terminalShortcut(event)) this.wasPressHandled = false;
  }

  /** Text no key press brought: an emoji picked, or dictated words. */
  private onInput(event: InputEvent): void {
    const isOwn = !event.composed || !this.isKeyDown;
    if (!event.data || event.inputType !== "insertText" || !isOwn || this.wasPressHandled) return;
    if (this.isComposing) return;
    this.hasPendingDeadKey = false;
    this.type(event.data);
    event.preventDefault();
  }

  // --- Input methods

  /** Whether a key is the terminal's, and not part of what an input method composes. */
  private passesComposition(event: KeyboardEvent): boolean {
    // The key code an input method gives every key it takes.
    const isTaken = event.keyCode === 229;
    if (this.isComposing || this.isSendingComposition) {
      if (isTaken || COMPOSING_KEYS.has(event.key)) return false;
      // Any other key ends it: its text goes first.
      this.finishComposition(false);
    }
    if (!isTaken) return true;
    this.sendTextareaChange();
    return false;
  }

  private onCompositionStart(): void {
    const { textarea, composition } = this.options;
    this.isComposing = true;
    this.composed.start = textarea.value.length;
    this.sentEarly = "";
    composition.textContent = "";
    composition.hidden = false;
    this.placeAtCursor();
  }

  private onCompositionUpdate(data: string): void {
    const { textarea, composition } = this.options;
    composition.textContent = data;
    this.placeAtCursor();
    setTimeout(() => {
      this.composed.end = textarea.value.length;
    }, 0);
  }

  /** `isSettling`: the textarea gets the final text only after the event. */
  private finishComposition(isSettling: boolean): void {
    const { textarea, composition } = this.options;
    composition.hidden = true;
    this.isComposing = false;
    if (!isSettling) {
      this.isSendingComposition = false;
      this.type(textarea.value.slice(this.composed.start, this.composed.end));
      return;
    }
    const { start } = this.composed;
    this.isSendingComposition = true;
    setTimeout(() => {
      if (!this.isSendingComposition) return;
      this.isSendingComposition = false;
      // Another composition may have begun behind this one.
      const end = this.isComposing ? this.composed.start : undefined;
      this.type(textarea.value.slice(start + this.sentEarly.length, end));
    }, 0);
  }

  /** An input method took a key without composing, such as a digit or a full stop. */
  private sendTextareaChange(): void {
    const { textarea } = this.options;
    const before = textarea.value;
    setTimeout(() => {
      if (this.isComposing) return;
      const after = textarea.value;
      this.sentEarly = after.replace(before, "");
      if (after.length > before.length) this.type(this.sentEarly);
      else if (after.length < before.length) this.type("\x7f");
      else if (after !== before) this.type(after);
    }, 0);
  }

  /**
   * Put the textarea and the composed text at the cursor, where input methods open their windows.
   * Only when one may: the page is laid out again each time.
   */
  private placeAtCursor(): void {
    const { textarea, composition, cell } = this.options;
    const cursor = this.options.state()?.cursor;
    if (!cursor) return;
    const { width, height } = cell();
    const place = `translate(${cursor.column * width}px, ${cursor.row * height}px)`;
    if (textarea.style.transform === place) return;
    textarea.style.transform = place;
    composition.style.transform = place;
    composition.style.lineHeight = `${height}px`;
  }

  // --- The clipboard

  private onCopy(event: ClipboardEvent): void {
    const text = this.options.selection();
    if (text === null) return;
    event.clipboardData?.setData("text/plain", text);
    event.preventDefault();
  }

  private onPaste(event: ClipboardEvent): void {
    event.stopPropagation();
    event.preventDefault();
    const text = event.clipboardData?.getData("text/plain");
    if (!text) return;
    const lines = text.replaceAll(/\r?\n/g, "\r");
    if (this.modes?.bracketedPaste) {
      // The markers are the terminal's own, so the text may hold no escapes: each shows as a symbol.
      this.type(`\x1b[200~${lines.replaceAll("\x1b", "\u241b")}\x1b[201~`);
    } else this.type(lines);
    this.options.textarea.value = "";
  }

  // --- The mouse

  private placeOf(event: MouseEvent): { x: number; y: number } {
    const { left, top } = this.options.container.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  }

  /** Whether the program gets the mouse. Shift keeps it for selecting, but not on a Mac. */
  private isTracking(event: MouseEvent): boolean {
    const tracking = this.modes?.mouseTracking ?? "none";
    return tracking !== "none" && (IS_MAC || !event.shiftKey);
  }

  /** Tell the program of the mouse; whether it wanted to know. */
  private report(event: MouseEvent, action: MouseAction, button: number): boolean {
    const state = this.options.state();
    if (!state) return false;
    const { x, y } = this.placeOf(event);
    const { width, height } = this.options.cell();
    const within = (value: number, count: number) => Math.max(1, Math.min(value, count));
    const report = encodeMouse(
      {
        action,
        button,
        column: within(Math.floor(x / width) + 1, state.cols),
        row: within(Math.floor(y / height) + 1, state.rows),
        x: Math.max(0, Math.round(x)),
        y: Math.max(0, Math.round(y)),
        shift: event.shiftKey,
        alt: event.altKey,
        ctrl: event.ctrlKey,
      },
      state.modes.mouseTracking,
      state.modes.mouseEncoding,
    );
    if (report === null) return false;
    this.options.send(report);
    return true;
  }

  private onMouseDown(event: MouseEvent): void {
    // The textarea keeps the focus.
    event.preventDefault();
    this.options.textarea.focus({ preventScroll: true });
    this.pressedAt = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    if (this.isTracking(event)) {
      this.isReporting = true;
      this.report(event, "down", Math.min(event.button, 3));
      return;
    }
    if (event.button !== 0) return;
    const { command } = this.options;
    const at = this.placeOf(event);
    if (event.shiftKey && this.options.selection() !== null) {
      this.selecting = 1;
      command({ type: "select", action: "extend", at, clicks: 1, isBlock: false });
      return;
    }
    this.selecting = Math.min(3, Math.max(1, event.detail));
    command({ type: "select", action: "start", at, clicks: this.selecting, isBlock: event.altKey });
  }

  private onDrag(event: MouseEvent): void {
    if (this.isReporting) {
      if (event.buttons) this.report(event, "move", heldButton(event));
      return;
    }
    if (this.selecting === 0) return;
    const at = this.placeOf(event);
    const { selecting: clicks } = this;
    this.options.command({ type: "select", action: "extend", at, clicks, isBlock: false });
  }

  private onMouseUp(event: MouseEvent): void {
    if (this.isReporting) {
      this.report(event, "up", Math.min(event.button, 3));
      if (event.buttons === 0) this.isReporting = false;
      // A link opens where the program hears of the click too.
      if (event.button === 0 && !this.hasMoved(event)) this.options.clickLink(event);
      return;
    }
    if (this.selecting === 0 || event.button !== 0) return;
    const { selecting: clicks, pressedAt } = this;
    this.selecting = 0;
    const at = this.placeOf(event);
    this.options.command({ type: "select", action: "end", at, clicks, isBlock: false });
    if (this.hasMoved(event) || clicks !== 1) return;
    const isQuick = pressedAt !== null && event.timeStamp - pressedAt.time < MOVE_CURSOR_MS;
    if (event.altKey && isQuick) this.options.command({ type: "move-cursor", at });
    this.options.clickLink(event);
  }

  /** Whether the pointer went anywhere since the button was pressed. */
  private hasMoved({ clientX, clientY }: MouseEvent): boolean {
    const { pressedAt } = this;
    return pressedAt !== null && Math.hypot(clientX - pressedAt.x, clientY - pressedAt.y) > 3;
  }

  private onMouseMove(event: MouseEvent): void {
    if (event.buttons) return;
    if (this.isTracking(event)) this.report(event, "move", 3);
    this.hover(this.placeOf(event));
  }

  private hovered: string | null = null;
  /** Say which cell the pointer is on, once for each. */
  private hover(at: { x: number; y: number } | null): void {
    const { width, height } = this.options.cell();
    const cell = at && `${Math.floor(at.x / width)},${Math.floor(at.y / height)}`;
    if (cell === this.hovered) return;
    this.hovered = cell;
    this.options.command({ type: "hover", at });
  }

  private onContextMenu(event: MouseEvent): void {
    const { textarea, selection, command } = this.options;
    if (IS_MAC && !this.isTracking(event)) {
      command({ type: "select-word", at: this.placeOf(event) });
    }
    // The menu acts on the element under the pointer: Copy is on when it has selected text.
    textarea.value = selection() ?? " ";
    textarea.select();
  }

  private onWheel(event: WheelEvent): void {
    if (event.deltaY === 0 || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const state = this.options.state();
    if (!state) return;
    const { height } = this.options.cell();
    const isPixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL;
    const isTracking = this.isTracking(event);
    if (isTracking || state.modes.isAlternate) {
      // One step for each event at most, as programs expect of a wheel.
      const isTrackpad = isPixels && Math.abs(event.deltaY) < TRACKPAD_LINES;
      const share = isTrackpad ? TRACKPAD_SHARE : 1;
      const lines = (isPixels ? event.deltaY / height : event.deltaY) * share;
      this.partialSteps += lines;
      const steps = Math.trunc(this.partialSteps);
      this.partialSteps -= steps;
      if (steps === 0) return;
      const isUp = event.deltaY < 0;
      if (isTracking && this.report(event, isUp ? "wheel-up" : "wheel-down", 3)) return;
      if (!state.modes.isAlternate) return;
      const prefix = state.modes.applicationCursorKeys ? "\x1bO" : "\x1b[";
      this.options.send(prefix + (isUp ? "A" : "B"));
      return;
    }
    const pixels = WHEEL_STEP * notchesOf(event) * (event.altKey ? FAST_WHEEL : 1);
    // The slowest turns still move.
    const whole = pixels < 0 ? Math.floor(pixels) : Math.ceil(pixels);
    // There is nothing below the bottom to keep a part of a line for.
    const kept = state.isAtBottom ? Math.min(0, this.partialLines) : this.partialLines;
    const lines = Math.round(kept + whole / height);
    this.partialLines = kept + whole / height - lines;
    if (lines !== 0) this.options.command({ type: "scroll", to: lines });
  }
}

/** How many notches of a wheel an event stands for, down when positive, as VS Code counts them. */
function notchesOf(event: WheelEvent): number {
  // Chromium's own count, which web standards left behind.
  const { wheelDeltaY } = event as { wheelDeltaY?: unknown };
  if (typeof wheelDeltaY === "number") return -wheelDeltaY / 120;
  return event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? event.deltaY / 40 : event.deltaY;
}

function cancel(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

/**
 * Whether the system may show something at the cursor for a key: an input method, the accents of a
 * letter that is held, or the emoji picker.
 */
function opensAtCursor(event: KeyboardEvent, wasHeld: boolean): boolean {
  const isHeldLetter = event.repeat && !wasHeld && event.key.length === 1;
  return event.keyCode === 229 || isHeldLetter || (event.ctrlKey && event.metaKey);
}

/** Whether the modifiers held pick a character rather than being the terminal's. */
function isThirdLevel(event: KeyboardEvent): boolean {
  const isPicking =
    IS_WINDOWS &&
    ((event.altKey && event.ctrlKey && !event.metaKey) || event.getModifierState("AltGraph"));
  return isPicking && (event.type === "keypress" || !event.keyCode || event.keyCode > 47);
}

function heldButton({ buttons }: MouseEvent): number {
  if (buttons & 1) return 0;
  if (buttons & 4) return 1;
  return buttons & 2 ? 2 : 3;
}
