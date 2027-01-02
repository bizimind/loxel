/** Input to a terminal as the user's: real key, pointer and input-method events, through CDP. */
import type { PageProbe } from "./page-probe";
import type { Rig } from "./rig";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

const MODIFIERS = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;
export type Modifier = keyof typeof MODIFIERS;
const maskOf = (modifiers: readonly Modifier[]) =>
  modifiers.reduce((mask, modifier) => mask + MODIFIERS[modifier], 0);

/** Key codes of the keys that are not letters or digits. */
const KEY_CODES: Record<string, [code: string, keyCode: number]> = {
  Enter: ["Enter", 13],
  Tab: ["Tab", 9],
  Backspace: ["Backspace", 8],
  Escape: ["Escape", 27],
  " ": ["Space", 32],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
  End: ["End", 35],
  Home: ["Home", 36],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowUp: ["ArrowUp", 38],
  ArrowRight: ["ArrowRight", 39],
  ArrowDown: ["ArrowDown", 40],
  Insert: ["Insert", 45],
  Delete: ["Delete", 46],
  ";": ["Semicolon", 186],
  "=": ["Equal", 187],
  ",": ["Comma", 188],
  "-": ["Minus", 189],
  ".": ["Period", 190],
  "/": ["Slash", 191],
  "`": ["Backquote", 192],
  "[": ["BracketLeft", 219],
  "\\": ["Backslash", 220],
  "]": ["BracketRight", 221],
  "'": ["Quote", 222],
};

function codeOf(key: string): [code: string, keyCode: number] {
  const known = KEY_CODES[key];
  if (known) return known;
  if (/^F\d+$/.test(key)) return [key, 111 + Number(key.slice(1))];
  if (/^\d$/.test(key)) return [`Digit${key}`, key.charCodeAt(0)];
  return [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
}

/**
 * Press a key. `typed` is the text it makes, where that is not the key itself, and "" for none;
 * `as` is the key's name to the page where the layout gives it another.
 */
export async function pressKey(
  { page }: Rig,
  key: string,
  modifiers: readonly Modifier[] = [],
  { typed, as }: { typed?: string; as?: string } = {},
): Promise<void> {
  const [code, windowsVirtualKeyCode] = codeOf(key);
  const isCommand = modifiers.some((modifier) => modifier !== "shift");
  const usual = key === "Enter" ? "\r" : key.length === 1 && !isCommand ? key : "";
  const text = typed ?? usual;
  const shared = { key: as ?? key, code, windowsVirtualKeyCode, modifiers: maskOf(modifiers) };
  const type = text ? "keyDown" : "rawKeyDown";
  await page.send("Input.dispatchKeyEvent", { ...shared, type, text });
  await page.send("Input.dispatchKeyEvent", { ...shared, type: "keyUp" });
}

const MODIFIER_KEYS: Record<Modifier, [key: string, code: string, keyCode: number]> = {
  alt: ["Alt", "AltLeft", 18],
  ctrl: ["Control", "ControlLeft", 17],
  meta: ["Meta", "MetaLeft", 91],
  shift: ["Shift", "ShiftLeft", 16],
};

/** Press modifiers one after the other, as a keyboard does before the key they are for. */
export async function holdModifiers({ page }: Rig, modifiers: readonly Modifier[]): Promise<void> {
  for (const [index, modifier] of modifiers.entries()) {
    const [key, code, windowsVirtualKeyCode] = MODIFIER_KEYS[modifier];
    const held = maskOf(modifiers.slice(0, index + 1));
    const event = { type: "rawKeyDown", key, code, windowsVirtualKeyCode, modifiers: held };
    await page.send("Input.dispatchKeyEvent", event);
  }
}

export async function releaseModifiers(
  { page }: Rig,
  modifiers: readonly Modifier[],
): Promise<void> {
  for (const [index, modifier] of modifiers.entries()) {
    const [key, code, windowsVirtualKeyCode] = MODIFIER_KEYS[modifier];
    const held = maskOf(modifiers.slice(index + 1));
    const event = { type: "keyUp", key, code, windowsVirtualKeyCode, modifiers: held };
    await page.send("Input.dispatchKeyEvent", event);
  }
}

export interface Cell {
  column: number;
  row: number;
}

export class TerminalUser {
  constructor(
    private readonly rig: Rig,
    readonly id: string,
    private readonly cell: { width: number; height: number },
  ) {}

  /** See {@link pressKey}. */
  key(
    key: string,
    modifiers: readonly Modifier[] = [],
    options: { typed?: string; as?: string } = {},
  ): Promise<void> {
    return pressKey(this.rig, key, modifiers, options);
  }

  async type(text: string): Promise<void> {
    for (const char of text) {
      const isUpper = char !== char.toLowerCase();
      await this.key(char, isUpper ? ["shift"] : []);
    }
  }

  /** What an input method shows while it composes, before `commit`. */
  compose(text: string): Promise<unknown> {
    const end = text.length;
    return this.rig.page.send("Input.imeSetComposition", {
      text,
      selectionStart: end,
      selectionEnd: end,
    });
  }

  /** An input method's final text, or text that no key made. */
  commit(text: string): Promise<unknown> {
    return this.rig.page.send("Input.insertText", { text });
  }

  /** The point in the page `share` of the way across a cell. */
  private async pointOf({ column, row }: Cell, share: number): Promise<{ x: number; y: number }> {
    const { x, y } = await this.rig.page.evaluate((id) => benchProbe.originOf(id), this.id);
    const { width, height } = this.cell;
    return { x: x + (column + share) * width, y: y + (row + 0.5) * height };
  }

  async mouse(
    type: "mousePressed" | "mouseReleased" | "mouseMoved",
    at: Cell,
    {
      modifiers = [],
      button = "left",
      clickCount = 1,
      isHeld = type === "mousePressed",
      share = 0.3,
    }: {
      modifiers?: readonly Modifier[];
      button?: "left" | "middle" | "right" | "none";
      clickCount?: number;
      isHeld?: boolean;
      share?: number;
    } = {},
  ): Promise<void> {
    const buttons = { left: 1, right: 2, middle: 4, none: 0 }[button];
    await this.rig.page.send("Input.dispatchMouseEvent", {
      type,
      ...(await this.pointOf(at, share)),
      button,
      buttons: isHeld ? buttons : 0,
      clickCount: type === "mouseMoved" ? 0 : clickCount,
      modifiers: maskOf(modifiers),
    });
  }

  async click(
    at: Cell,
    options: { modifiers?: readonly Modifier[]; button?: "left" | "middle" | "right" } = {},
  ): Promise<void> {
    await this.mouse("mousePressed", at, options);
    await this.mouse("mouseReleased", at, options);
  }

  /** Click `count` times in place, as a double or triple click. */
  async multiClick(at: Cell, count: number): Promise<void> {
    for (let clickCount = 1; clickCount <= count; clickCount++) {
      await this.mouse("mousePressed", at, { clickCount });
      await this.mouse("mouseReleased", at, { clickCount });
    }
  }

  async drag(from: Cell, to: Cell, modifiers: readonly Modifier[] = []): Promise<void> {
    await this.mouse("mousePressed", from, { modifiers });
    const middle = { column: (from.column + to.column) >> 1, row: (from.row + to.row) >> 1 };
    for (const at of [middle, to]) await this.mouse("mouseMoved", at, { modifiers, isHeld: true });
    await this.mouse("mouseReleased", to, { modifiers });
  }

  async wheel(at: Cell, deltaY: number, modifiers: readonly Modifier[] = []): Promise<void> {
    await this.rig.page.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      ...(await this.pointOf(at, 0.5)),
      deltaX: 0,
      deltaY,
      modifiers: maskOf(modifiers),
    });
  }

  async pointerShape(at: Cell): Promise<string> {
    const { x, y } = await this.pointOf(at, 0.5);
    return this.rig.page.evaluate((left, top) => benchProbe.pointerShape(left, top), x, y);
  }

  paste(text: string): Promise<void> {
    return this.rig.page.evaluate((pasted) => benchProbe.paste(pasted), text);
  }

  copied(): Promise<string> {
    return this.rig.page.evaluate(() => benchProbe.copied());
  }

  /** The lines on screen, wherever the terminal is scrolled to. */
  rows(): Promise<string[]> {
    return this.rig.drawing.evaluate((id) => benchProbe.rowsOf(id), this.id);
  }

  print(text: string): Promise<number> {
    return this.rig.host.emit([this.id], text);
  }

  received(): Promise<string> {
    return this.rig.host.takeInput(this.id);
  }
}
