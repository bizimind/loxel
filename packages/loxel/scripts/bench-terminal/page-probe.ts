/**
 * Runs in the app's window: opens and moves terminal panels through dockview's own API, and reports
 * when an xterm.js terminal draws the text a measurement waits for. The benchmark bundles it and
 * evaluates it in the page, so the app ships none of it. The other renderer's drawing is watched in
 * its worker (worker-probe.ts).
 */
import type { Terminal as XTerm } from "@xterm/xterm";
import type { DockviewApi, IDockviewPanel } from "dockview-react";

interface Fiber {
  return: Fiber | null;
  memoizedProps: Record<string, unknown> | null;
  memoizedState: Hook | null;
}
interface Hook {
  memoizedState: unknown;
  next: Hook | null;
}

/** Milliseconds on a clock every process of the machine shares. */
const clock = () => performance.timeOrigin + performance.now();

function fiberOf(element: Element): Fiber | null {
  const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"));
  return key ? (element as unknown as Record<string, Fiber>)[key]! : null;
}

function* ancestors(element: Element): Generator<Fiber> {
  for (let fiber = fiberOf(element); fiber; fiber = fiber.return) yield fiber;
}

function* hooks(fiber: Fiber): Generator {
  for (let hook = fiber.memoizedState; hook && "next" in hook; hook = hook.next) {
    yield hook.memoizedState;
  }
}

const isRef = (value: unknown): value is { current: unknown } =>
  typeof value === "object" && value !== null && "current" in value;

const isXTerm = (value: unknown): value is XTerm =>
  typeof value === "object" && value !== null && "buffer" in value && "onRender" in value;

/** The shown layout's dockview, and an element of it, which is gone once another is shown. */
let shown: { api: DockviewApi; element: Element } | null = null;

/** The center layout's dockview, found through any element of its panels or tabs. */
function dockview(): DockviewApi {
  if (shown?.element.isConnected && shown.api.panels.length) return shown.api;
  for (const element of document.querySelectorAll(".dv-tab *")) {
    for (const { memoizedProps } of ancestors(element)) {
      const found = memoizedProps?.containerApi;
      if (!found) continue;
      shown = { api: found as DockviewApi, element: document.querySelector(".dv-dockview")! };
      return shown.api;
    }
  }
  throw new Error("No dockview panel is mounted");
}

const panelId = (terminalId: string) =>
  dockview().panels.find((panel) => panel.params?.terminalId === terminalId)?.id ??
  `terminal-${terminalId}`;

function panelOf(terminalId: string): IDockviewPanel {
  const panel = dockview().getPanel(panelId(terminalId));
  if (!panel) {
    const shown = dockview().panels.map(({ id, title }) => `${title} (${id})`);
    throw new Error(`No panel shows terminal ${terminalId}, only ${shown.join(", ")}`);
  }
  return panel;
}

const xterms = new Map<string, XTerm>();

/** The xterm.js instance of a mounted terminal, or null on the other renderer. */
function xtermOf(terminalId: string): XTerm | null {
  const known = xterms.get(terminalId);
  if (known?.element?.isConnected) return known;
  for (const { parentElement: element } of document.querySelectorAll(".xterm")) {
    if (!element) continue;
    for (const fiber of ancestors(element)) {
      if (fiber.memoizedProps?.terminalId === undefined || !fiber.memoizedState) continue;
      const id = String(fiber.memoizedProps.terminalId);
      for (const hook of hooks(fiber)) {
        if (isRef(hook) && isXTerm(hook.current)) xterms.set(id, hook.current);
      }
      break;
    }
  }
  const found = xterms.get(terminalId);
  return found?.element?.isConnected ? found : null;
}

function shows(terminal: XTerm, text: string): boolean {
  const { active } = terminal.buffer;
  for (let row = terminal.rows - 1; row >= 0; row--) {
    if (
      active
        .getLine(active.viewportY + row)
        ?.translateToString(true)
        .includes(text)
    )
      return true;
  }
  return false;
}

/** When each watched xterm.js terminal drew, since `watchDraws`. */
const draws = new Map<string, number[]>();
const waits = new Map<string, Promise<number>>();
const inputs: UserInput[] = [];
let isWatchingInput = false;
let activation: number | null = null;
/** Every status line a terminal showed since the page was loaded, however briefly. */
const messages = new Set<string>();
new MutationObserver(() => {
  for (const { textContent } of document.querySelectorAll("[data-terminal-id] [role=status]")) {
    if (textContent) messages.add(textContent);
  }
}).observe(document, { subtree: true, childList: true, characterData: true });
const sizes = new Map<string, SizeChange[]>();
const sizeWatches: { dispose(): void }[] = [];
const contexts = { created: 0, lost: 0 };
// Called with its canvas as `this` below.
// oxlint-disable-next-line typescript/unbound-method
const originalGetContext = HTMLCanvasElement.prototype.getContext;

/** What the user did, when the page heard of it. */
export interface UserInput {
  type: string;
  at: number;
}

/** A terminal's size from a moment on, in CSS pixels. */
export interface SizeChange {
  at: number;
  width: number;
  height: number;
}

const probe = {
  clock,

  terminalIds: () =>
    dockview().panels.flatMap((panel) =>
      typeof panel.params?.terminalId === "string" ? [panel.params.terminalId] : [],
    ),

  /** The worktree of the terminals in the shown layout. */
  shownWorktree(): string | null {
    const panel = dockview().panels.find((shownPanel) => shownPanel.params?.terminalId);
    return typeof panel?.params?.worktreePath === "string" ? panel.params.worktreePath : null;
  },

  /** Add terminal panels, as tabs of one group or each in a cell of a grid. */
  open(
    ids: string[],
    options: { worktreePath: string; columns?: number; focus?: boolean; isEmpty?: boolean },
  ): number {
    const dv = dockview();
    const startedAt = clock();
    const { worktreePath, columns } = options;
    for (const [index, terminalId] of ids.entries()) {
      const above = columns && index >= columns ? ids[index - columns] : undefined;
      const left = columns && index > 0 ? ids[index - 1] : undefined;
      const position = above
        ? { referencePanel: `terminal-${above}`, direction: "below" as const }
        : left
          ? { referencePanel: `terminal-${left}`, direction: "right" as const }
          : undefined;
      dv.addPanel({
        id: `terminal-${terminalId}`,
        component: "terminal",
        tabComponent: "terminalTab",
        title: `T${index + 1}`,
        params: options.isEmpty ? {} : { terminalId, worktreePath },
        inactive: options.focus === false,
        ...(position ? { position } : {}),
      });
    }
    return startedAt;
  },

  /** Add background tabs like a terminal's, with no terminal in them. */
  openEmptyTabs(count: number): void {
    for (let index = 0; index < count; index++) {
      dockview().addPanel({
        id: `empty-${crypto.randomUUID()}`,
        component: "terminal",
        tabComponent: "terminalTab",
        title: `E${index + 1}`,
        params: {},
        inactive: true,
      });
    }
  },

  /** Give every group of the grid the same share of the area. */
  evenGrid(columns: number): void {
    const dv = dockview();
    const rows = Math.ceil(dv.groups.length / columns);
    for (const group of dv.groups) {
      group.api.setSize({ width: dv.width / columns, height: dv.height / rows });
    }
  },

  close(terminalId: string): void {
    panelOf(terminalId).api.close();
  },

  /** Frames the page produced in `ms`. */
  countFrames(ms: number): Promise<number> {
    return new Promise((resolve) => {
      let frames = 0;
      const end = performance.now() + ms;
      const tick = () => {
        if (performance.now() >= end) return resolve(frames);
        frames++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  },

  closeAll(except: string[] = []): void {
    for (const panel of [...dockview().panels]) {
      const isKept = except.some((id) => panel.params?.terminalId === id || panel.id.endsWith(id));
      if (!isKept) panel.api.close();
    }
  },

  hasFocus: (terminalId: string): boolean =>
    !!document.activeElement?.closest(`[data-terminal-id="${terminalId}"]`) ||
    !!xtermOf(terminalId)?.element?.contains(document.activeElement),

  /** The terminals on screen. */
  shownTerminals: (): string[] =>
    dockview().panels.flatMap(({ api, params }) =>
      api.isVisible && typeof params?.terminalId === "string" ? [params.terminalId] : [],
    ),

  focus(terminalId: string): void {
    panelOf(terminalId).api.setActive();
    const host = document.querySelector<HTMLTextAreaElement>(
      `[data-terminal-id="${terminalId}"] textarea`,
    );
    if (host) host.focus();
    else xtermOf(terminalId)?.focus();
  },

  /**
   * Where a terminal's text is in the page, inside its padding. The edges are even numbers of CSS
   * pixels, which are whole device pixels at 1.5x too.
   */
  textAreaOf(terminalId: string): { x: number; y: number; width: number; height: number } {
    const padding = 12;
    const card = panelOf(terminalId)
      .group.element.querySelector(".dv-content-container")!
      .getBoundingClientRect();
    const even = (value: number) => Math.floor(value / 2) * 2;
    const [x, y] = [even(card.x + padding), even(card.y + padding)];
    return { x, y, width: even(card.right - padding - x), height: even(card.bottom - padding - y) };
  },

  /** The cells there is room for in a terminal's panel as it is laid out now. */
  roomIn(terminalId: string, cell: { width: number; height: number }): string | null {
    const room = document.querySelector(
      `[data-terminal-id="${terminalId}"] textarea`,
    )?.parentElement;
    if (!room?.clientWidth) return null;
    const cols = Math.floor((room.clientWidth - 14) / cell.width);
    return `${cols}x${Math.floor(room.clientHeight / cell.height)}`;
  },

  /** What the window's terminals said beside their screens, of an error or an end. */
  terminalMessages: (): string[] => [...messages],

  /** Note when dockview starts to bring a terminal's tab to the front. */
  watchActivation(terminalId: string): void {
    const tab = panelOf(terminalId).view.tab.element.closest(".dv-tab")!;
    activation = null;
    tab.setAttribute = (name: string, value: string) => {
      if (name === "aria-selected" && value === "true") activation ??= clock();
      Element.prototype.setAttribute.call(tab, name, value);
    };
  },
  activatedAt: (): number | null => activation,

  /** The middle of a worktree's entry in the sidebar. */
  worktreeEntry(path: string): { x: number; y: number } {
    for (const entry of document.querySelectorAll("[data-sidebar-entry]")) {
      if (!entry.getAttribute("data-sidebar-entry")!.endsWith(`:${path}`)) continue;
      const { x, y, width, height } = entry.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }
    throw new Error(`The sidebar does not list ${path}`);
  },

  /** Whether a change of the layout is being animated: what is clicked now may be something else. */
  isMoving: (): boolean => document.documentElement.hasAttribute("data-panel-moving"),

  /** Whether a terminal's tab is the one that its group shows. */
  isInFront: (terminalId: string): boolean => panelOf(terminalId).api.isVisible,

  /** The middle of a terminal's tab, which is brought into view. */
  tabOf(terminalId: string): { x: number; y: number } {
    const tab = panelOf(terminalId).view.tab.element;
    tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    const { x, y, width, height } = tab.getBoundingClientRect();
    return { x: x + width / 3, y: y + height / 2 };
  },

  /** Have the next terminal opened get this ID. */
  nameNext(terminalId: string): void {
    const original = crypto.randomUUID.bind(crypto);
    crypto.randomUUID = () => {
      crypto.randomUUID = original;
      return terminalId as ReturnType<typeof original>;
    };
  },

  /** A point of the border to drag at the right of a terminal's group. */
  sashBeside(terminalId: string): { x: number; y: number } {
    const { right, top, height } = panelOf(terminalId).group.element.getBoundingClientRect();
    for (const sash of document.querySelectorAll(".dv-sash")) {
      const box = sash.getBoundingClientRect();
      const isBeside = Math.abs(box.x + box.width / 2 - right) < 10 && box.height > box.width;
      if (isBeside && box.top < top + height && box.bottom > top) {
        return { x: box.x + box.width / 2, y: top + height / 2 };
      }
    }
    throw new Error(`There is no border at the right of terminal ${terminalId}`);
  },

  /** Note when the panels of terminals get another size in cells, as their sizes change. */
  watchSizes(terminalIds: string[]): void {
    for (const watch of sizeWatches.splice(0)) watch.dispose();
    sizes.clear();
    for (const id of terminalIds) {
      const changes: SizeChange[] = [];
      const { api } = panelOf(id);
      const note = () => changes.push({ at: clock(), width: api.width, height: api.height });
      note();
      sizes.set(id, changes);
      sizeWatches.push(api.onDidDimensionsChange(note));
    }
  },
  /** The sizes of each since then, as the room for its cells, the one at the start first. */
  takeSizes(): Record<string, SizeChange[]> {
    return Object.fromEntries(
      [...sizes].map(([id, changes]) => {
        const room = document.querySelector(`[data-terminal-id="${id}"] textarea`)!.parentElement!;
        const { width, height } = changes.at(-1)!;
        const margin = { width: width - room.clientWidth, height: height - room.clientHeight };
        return [
          id,
          changes.map((change) => ({
            at: change.at,
            width: change.width - margin.width,
            height: change.height - margin.height,
          })),
        ];
      }),
    );
  },

  /** The middle of a terminal's panel, in the page. */
  centerOf(terminalId: string): { x: number; y: number } {
    const card = panelOf(terminalId).group.element.getBoundingClientRect();
    return { x: card.x + card.width / 2, y: card.y + card.height / 2 };
  },

  size(terminalId: string): { cols: number; rows: number } | null {
    const terminal = xtermOf(terminalId);
    return terminal && { cols: terminal.cols, rows: terminal.rows };
  },

  /** The number in the `LINE-<n>-` on the first line shown, for a terminal showing numbered lines. */
  topLine(terminalId: string): number | null {
    const terminal = xtermOf(terminalId);
    if (!terminal) return null;
    const { active } = terminal.buffer;
    const line = active.getLine(active.viewportY)?.translateToString(true) ?? "";
    const number = /LINE-(\d+)-/.exec(line)?.[1];
    return number === undefined ? null : Number(number);
  },

  /** The lines a terminal shows, scrolled where it is. */
  rowsOf(terminalId: string): string[] {
    const terminal = xtermOf(terminalId);
    if (!terminal) return [];
    const { active } = terminal.buffer;
    return Array.from(
      { length: terminal.rows },
      (_, row) => active.getLine(active.viewportY + row)?.translateToString(true) ?? "",
    );
  },

  /** Where a terminal's first cell starts in the page. */
  originOf(terminalId: string): { x: number; y: number } {
    const element =
      document.querySelector(`[data-terminal-id="${terminalId}"] textarea`)?.parentElement ??
      xtermOf(terminalId)?.element?.querySelector(".xterm-screen");
    if (!element) throw new Error(`Terminal ${terminalId} is not on screen`);
    const { x, y } = element.getBoundingClientRect();
    return { x, y };
  },

  /** What copying would put on the clipboard, which is the user's and left alone. */
  copied(): string {
    const clipboardData = new DataTransfer();
    const init = { clipboardData, bubbles: true, cancelable: true };
    document.activeElement?.dispatchEvent(new ClipboardEvent("copy", init));
    return clipboardData.getData("text/plain");
  },

  paste(text: string): void {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", text);
    const init = { clipboardData, bubbles: true, cancelable: true };
    document.activeElement?.dispatchEvent(new ClipboardEvent("paste", init));
  },

  /** What the find bar says of its matches, null while it is closed. */
  findStatus(): string | null {
    const input = document.querySelector('input[aria-label="Find in terminal"]');
    return input && (input.parentElement?.querySelector("span")?.textContent ?? "");
  },

  /** The kinds of the panels open, and the cursor's shape over the pointer's place. */
  panels: () => dockview().panels.map((panel) => panel.id.replace(/^terminal-.*/, "terminal")),
  pointerShape: (x: number, y: number) => {
    const element = document.elementFromPoint(x, y);
    return element ? getComputedStyle(element).cursor : "";
  },

  groupCount: () => dockview().groups.length,

  /**
   * Start waiting for an xterm.js terminal, mounted or not yet, to draw a screen holding `text`;
   * `armed` answers when it did.
   */
  arm(token: string, terminalId: string, text: string, timeoutMs: number): void {
    const { promise, resolve, reject } = Promise.withResolvers<number>();
    // Reported by `armed`.
    promise.catch(() => {});
    waits.set(token, promise);
    let stop: (() => void) | undefined;
    const deadline = performance.now() + timeoutMs;
    const timer = setTimeout(() => {
      stop?.();
      reject(new Error(`"${text}" was not drawn in ${timeoutMs} ms`));
    }, timeoutMs);
    const look = () => {
      const terminal = xtermOf(terminalId);
      if (!terminal) {
        if (performance.now() < deadline) setTimeout(look, 1);
        return;
      }
      const watch = terminal.onRender(() => {
        if (!shows(terminal, text)) return;
        const at = clock();
        stop?.();
        clearTimeout(timer);
        resolve(at);
      });
      stop = () => watch.dispose();
    };
    look();
  },

  armed(token: string): Promise<number> {
    const wait = waits.get(token);
    if (!wait) throw new Error(`Nothing waits under ${token}`);
    return wait.finally(() => waits.delete(token));
  },

  watchDraws(ids: string[]): void {
    for (const id of ids) {
      const times: number[] = [];
      draws.set(id, times);
      xtermOf(id)?.onRender(() => times.push(clock()));
    }
  },

  takeDraws(): Record<string, number[]> {
    const taken = Object.fromEntries([...draws].map(([id, times]) => [id, [...times]]));
    for (const times of draws.values()) times.length = 0;
    return taken;
  },

  contexts: () => ({ ...contexts }),

  /** Terminals drawn by xterm.js's DOM renderer instead of WebGL, among those on screen. */
  domRendererCount: () =>
    [...document.querySelectorAll(".xterm")].filter(
      (element) =>
        (element as HTMLElement).checkVisibility() && element.querySelector(".xterm-rows > div"),
    ).length,

  /** Record when each key, press of the pointer, drag and turn of the wheel reached the page. */
  watchInput(): void {
    if (isWatchingInput) return;
    isWatchingInput = true;
    for (const type of ["keydown", "pointerdown", "pointermove", "wheel"] as const) {
      window.addEventListener(
        type,
        (event) => {
          // Without a button, moving is not yet doing anything.
          if (type === "pointermove" && (event as PointerEvent).buttons === 0) return;
          // Nor is holding a modifier.
          if (["Meta", "Control", "Alt", "Shift"].includes((event as KeyboardEvent).key)) return;
          inputs.push({ type, at: performance.timeOrigin + event.timeStamp });
        },
        true,
      );
    }
  },
  takeInputs: (): UserInput[] => inputs.splice(0),
};

HTMLCanvasElement.prototype.getContext = function getContext(
  this: HTMLCanvasElement,
  ...args: Parameters<typeof originalGetContext>
) {
  const context = originalGetContext.apply(this, args);
  if (args[0] === "webgl2" && context && !("benchCounted" in context)) {
    Object.assign(context, { benchCounted: true });
    contexts.created++;
    this.addEventListener("webglcontextlost", () => contexts.lost++);
  }
  return context;
} as typeof originalGetContext;

export type PageProbe = typeof probe;
Object.assign(globalThis, { benchProbe: probe });
