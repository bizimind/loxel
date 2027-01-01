/**
 * Uses terminals as a person does, in the real hidden app, and compares what both renderers make of
 * it: what the program receives, what is copied, what is on screen. xterm.js's terminal is the
 * reference, so a step passes when both do the same, and what it names in `expected`.
 *
 *   bun scripts/bench-terminal/interactions.ts [--only <part of a step's name>]
 */
import { parseArgs } from "node:util";

import type { PageProbe } from "./page-probe";
import { QUERIES } from "./queries";
import { Rig } from "./rig";
import { type Modifier, TerminalUser } from "./user-input";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

const { values } = parseArgs({ options: { only: { type: "string" } } });

interface Outcome {
  /** What the program was sent. */
  received: string;
  copied: string;
  rows: string[];
  /** Whatever a step looked at itself. */
  seen: unknown;
}

interface Step {
  name: string;
  /** Printed on a cleared terminal before. */
  print?: string;
  act: (user: TerminalUser, rig: Rig) => Promise<unknown>;
  expected?: Partial<Outcome>;
  /** Why the two are to differ, and how the new one is to behave. */
  differs?: { why: string; next: Partial<Outcome> };
}

const LINES = Array.from({ length: 300 }, (_, line) => `line ${line} of the history`).join("\r\n");
const TEXT = [
  "the quick-brown fox, jumps (over) the lazy.dog",
  "漢字かな wide 한국어 and é combining",
  `wrapped ${"word ".repeat(60)}end`,
  "trailing spaces   ",
  "last line",
].join("\r\n");
const press =
  (...keys: [key: string, modifiers?: Modifier[], options?: { typed?: string; as?: string }][]) =>
  async (user: TerminalUser) => {
    for (const [key, modifiers, options] of keys) await user.key(key, modifiers, options);
  };
const settled = () => Bun.sleep(120);

const keySteps: Step[] = [
  {
    name: "typing words",
    act: (user) => user.type("echo Hello-World 42"),
    expected: { received: "echo Hello-World 42" },
  },
  {
    name: "editing keys",
    act: press(["Enter"], ["Tab"], ["Backspace"], ["Escape"], ["Delete"], ["Insert"], [" "]),
    expected: { received: "\r\t\x7f\x1b\x1b[3~\x1b[2~ " },
  },
  {
    name: "arrows and paging",
    act: press(["ArrowUp"], ["ArrowDown"], ["ArrowRight"], ["ArrowLeft"], ["Home"], ["End"]),
    expected: { received: "\x1b[A\x1b[B\x1b[C\x1b[D\x1b[H\x1b[F" },
  },
  {
    name: "arrows in application mode",
    print: "\x1b[?1h",
    act: press(["ArrowUp"], ["ArrowLeft"], ["Home"], ["End"]),
    expected: { received: "\x1bOA\x1bOD\x1bOH\x1bOF" },
  },
  {
    name: "function keys",
    act: press(...Array.from({ length: 12 }, (_, index): [string] => [`F${index + 1}`])),
  },
  {
    name: "control keys",
    act: press(
      ["c", ["ctrl"]],
      ["a", ["ctrl"]],
      ["z", ["ctrl"]],
      [" ", ["ctrl"]],
      ["[", ["ctrl"]],
      ["\\", ["ctrl"]],
      ["r", ["ctrl"]],
      ["Backspace", ["ctrl"]],
    ),
  },
  {
    name: "Option as Meta",
    act: press(
      ["a", ["alt"], { as: "å" }],
      ["f", ["alt"], { as: "ƒ" }],
      [".", ["alt"], { as: "≥" }],
      ["Backspace", ["alt"]],
      ["Enter", ["alt"]],
      ["Escape", ["alt"]],
      ["d", ["alt", "shift"], { as: "Î" }],
    ),
  },
  {
    name: "arrows with modifiers",
    act: press(
      ["ArrowUp", ["shift"]],
      ["ArrowLeft", ["ctrl"]],
      ["ArrowRight", ["shift"]],
      ["ArrowUp", ["alt"]],
      ["Tab", ["shift"]],
      ["F5", ["shift"]],
      ["Delete", ["ctrl"]],
    ),
  },
  {
    name: "Loxel's own keys",
    act: press(
      ["Enter", ["shift"]],
      ["Enter", ["ctrl"]],
      ["l", ["meta"]],
      ["Backspace", ["meta"]],
      ["Delete", ["meta"]],
      ["ArrowLeft", ["meta"]],
      ["ArrowRight", ["meta"]],
      ["ArrowLeft", ["alt"]],
      ["ArrowRight", ["alt"]],
    ),
    expected: { received: "\x1b\r\x1b[13;5u\x0c\x15\x0b\x01\x05\x1bb\x1bf" },
  },
  {
    name: "symbols",
    act: async (user) => {
      await user.type("-=[]\\;',./`1234567890");
      for (const [key, as] of [
        ["1", "!"],
        ["2", "@"],
        ["/", "?"],
        ["'", '"'],
        ["`", "~"],
      ] as const)
        await user.key(key, ["shift"], { as, typed: as });
    },
    expected: { received: "-=[]\\;',./`1234567890!@?\"~" },
  },
];

const inputMethodSteps: Step[] = [
  {
    name: "a dead key and its letter",
    act: async (user) => {
      await user.key("e", ["alt"], { as: "Dead", typed: "" });
      await user.key("e", [], { as: "é", typed: "é" });
      await user.type("x");
    },
  },
  {
    name: "a composed word",
    act: async (user) => {
      for (const part of ["に", "にh", "にほ", "にほn", "にほん"]) await user.compose(part);
      await settled();
      await user.compose("日本");
      await user.commit("日本");
      await settled();
    },
    expected: { received: "日本" },
  },
  {
    name: "two compositions in a row, then typing",
    act: async (user) => {
      await user.compose("ㅎ");
      await user.compose("한");
      await user.commit("한");
      await settled();
      await user.compose("ㄱ");
      await user.compose("글");
      await user.commit("글");
      await settled();
      await user.type("ok");
    },
    expected: { received: "한글ok" },
  },
  {
    name: "a composition given up",
    act: async (user) => {
      await user.compose("にほ");
      await settled();
      await user.compose("");
      await settled();
      await user.type("a");
    },
  },
  {
    name: "an emoji picked from the system's panel",
    act: async (user) => {
      await user.commit("👩‍💻");
      await settled();
    },
    expected: { received: "👩‍💻" },
  },
  {
    name: "pasting",
    act: (user) => user.paste("one\ntwo\r\nthree"),
    expected: { received: "one\rtwo\rthree" },
  },
  {
    name: "pasting into a program that asked for bracketed paste",
    print: "\x1b[?2004h",
    act: (user) => user.paste("one\ntwo"),
    expected: { received: "\x1b[200~one\rtwo\x1b[201~" },
  },
  {
    name: "focus reports",
    print: "\x1b[?1004h",
    act: async (user, rig) => {
      await settled();
      await rig.page.evaluate(() => (document.activeElement as HTMLElement).blur());
      await settled();
      await rig.focus(user.id);
    },
  },
];

const selectionSteps: Step[] = [
  {
    name: "dragging over characters",
    print: TEXT,
    act: (user) => user.drag({ column: 4, row: 0 }, { column: 15, row: 0 }),
    expected: { copied: "quick-brown" },
  },
  {
    name: "dragging backwards over lines",
    print: TEXT,
    act: (user) => user.drag({ column: 9, row: 1 }, { column: 20, row: 0 }),
  },
  {
    name: "a double click on a word",
    print: TEXT,
    act: (user) => user.multiClick({ column: 6, row: 0 }, 2),
    expected: { copied: "quick-brown" },
  },
  {
    name: "a double click on wide characters",
    print: TEXT,
    act: (user) => user.multiClick({ column: 3, row: 1 }, 2),
    expected: { copied: "漢字かな" },
  },
  {
    name: "a double click on a separator",
    print: TEXT,
    act: (user) => user.multiClick({ column: 27, row: 0 }, 2),
  },
  {
    name: "a double click on empty space",
    print: TEXT,
    act: (user) => user.multiClick({ column: 90, row: 0 }, 2),
  },
  {
    name: "a triple click on a wrapped line",
    print: TEXT,
    act: (user) => user.multiClick({ column: 10, row: 3 }, 3),
  },
  {
    name: "a triple click on trailing spaces",
    print: `${"long ".repeat(8)}\r\n${TEXT}`,
    act: (user) => user.multiClick({ column: 3, row: 0 }, 3),
  },
  {
    name: "words dragged over whole",
    print: TEXT,
    act: async (user) => {
      await user.mouse("mousePressed", { column: 5, row: 0 });
      await user.mouse("mouseReleased", { column: 5, row: 0 });
      await user.mouse("mousePressed", { column: 5, row: 0 }, { clickCount: 2 });
      await user.mouse("mouseMoved", { column: 23, row: 0 }, { isHeld: true });
      await user.mouse("mouseReleased", { column: 23, row: 0 }, { clickCount: 2 });
    },
  },
  {
    name: "a block with Option",
    print: TEXT,
    act: (user) => user.drag({ column: 2, row: 0 }, { column: 9, row: 2 }, ["alt"]),
  },
  {
    name: "extending with Shift",
    print: TEXT,
    act: async (user) => {
      await user.drag({ column: 4, row: 0 }, { column: 9, row: 0 });
      await settled();
      await user.click({ column: 4, row: 1 }, { modifiers: ["shift"] });
    },
  },
  {
    name: "across the scrollback",
    print: LINES,
    act: async (user) => {
      await user.mouse("mousePressed", { column: 5, row: 10 });
      await user.mouse("mouseMoved", { column: 9, row: 10 }, { isHeld: true });
      await user.mouse("mouseReleased", { column: 9, row: 10 });
      await settled();
      await user.key("ArrowUp", ["meta"]);
      await settled();
      await user.click({ column: 5, row: 3 }, { modifiers: ["shift"] });
      await Bun.sleep(300);
    },
  },
  ...(
    [
      ["outside the panel", { column: 3, row: -3 }],
      ["outside the window", { column: 400, row: 3 }],
    ] as const
  ).map(([where, to]): Step => ({
    name: `a drag let go ${where}`,
    print: TEXT,
    act: async (user) => {
      await user.mouse("mousePressed", { column: 4, row: 3 });
      await user.mouse("mouseMoved", { column: 9, row: 3 }, { isHeld: true });
      await user.mouse("mouseMoved", to, { isHeld: true });
      await user.mouse("mouseReleased", to);
      await settled();
      const copied = await user.copied();
      // Nothing is held any more.
      await user.mouse("mouseMoved", { column: 20, row: 1 }, { button: "none" });
      await settled();
      return copied;
    },
  })),
  {
    name: "everything",
    print: LINES,
    act: async (user) => {
      await user.key("a", ["meta"]);
      await Bun.sleep(300);
    },
  },
  {
    name: "a selection while output goes on",
    print: TEXT,
    act: async (user) => {
      await user.multiClick({ column: 6, row: 0 }, 2);
      await settled();
      await user.print(`\r\n${LINES}`);
      await settled();
    },
    expected: { copied: "quick-brown" },
  },
  {
    name: "a click that lets the selection go",
    print: TEXT,
    act: async (user) => {
      await user.multiClick({ column: 6, row: 0 }, 2);
      await settled();
      await user.click({ column: 30, row: 4 });
    },
    expected: { copied: "" },
  },
  {
    name: "typing lets the selection go",
    print: TEXT,
    act: async (user) => {
      await user.multiClick({ column: 6, row: 0 }, 2);
      await settled();
      await user.type("a");
      await settled();
    },
    expected: { copied: "", received: "a" },
  },
];

const mouseModes: [name: string, mode: number][] = [
  ["presses only (X10)", 9],
  ["presses and releases", 1000],
  ["drags", 1002],
  ["every move", 1003],
];
const encodings: [name: string, set: string][] = [
  ["", ""],
  [" as SGR", "\x1b[?1006h"],
  [" as SGR pixels", "\x1b[?1016h"],
];
const UNSENT = "today's terminal never sends reports in the oldest encoding";
/** What the steps below make in the oldest encoding: a button, a column and a row, each from 32. */
const PLAIN_REPORTS: Record<number, string> = {
  9: "\x1b[M &#\x1b[M\"'#\x1b[M!(#\x1b[M )#\x1b[M +$",
  1000: "\x1b[M &#\x1b[M#&#\x1b[M\"'#\x1b[M#'#\x1b[M!(#\x1b[M#(#\x1b[M0)#\x1b[M3)#\x1b[M +$\x1b[M#5%\x1b[Ma+$\x1b[M`+$",
  1002: "\x1b[M &#\x1b[M#&#\x1b[M\"'#\x1b[M#'#\x1b[M!(#\x1b[M#(#\x1b[M0)#\x1b[M3)#\x1b[M +$\x1b[M@0$\x1b[M@5%\x1b[M#5%\x1b[Ma+$\x1b[M`+$",
  1003: "\x1b[MC$\"\x1b[M &#\x1b[M#&#\x1b[M\"'#\x1b[M#'#\x1b[M!(#\x1b[M#(#\x1b[M0)#\x1b[M3)#\x1b[M +$\x1b[M@0$\x1b[M@5%\x1b[M#5%\x1b[Ma+$\x1b[M`+$",
};
const mouseSteps: Step[] = [
  ...mouseModes.flatMap(([name, mode]) =>
    encodings.map(([encoding, set]): Step => ({
      name: `mouse reports of ${name}${encoding}`,
      print: `${TEXT}\x1b[?${mode}h${set}`,
      act: async (user) => {
        await settled();
        await user.mouse("mouseMoved", { column: 3, row: 1 }, { button: "none" });
        await user.click({ column: 5, row: 2 });
        await user.click({ column: 6, row: 2 }, { button: "right" });
        await user.click({ column: 7, row: 2 }, { button: "middle" });
        await user.click({ column: 8, row: 2 }, { modifiers: ["ctrl"] });
        await user.drag({ column: 10, row: 3 }, { column: 20, row: 4 });
        await user.wheel({ column: 10, row: 3 }, 120);
        await user.wheel({ column: 10, row: 3 }, -120);
      },
      ...(set
        ? {}
        : { differs: { why: UNSENT, next: { received: PLAIN_REPORTS[mode]!, copied: "" } } }),
    })),
  ),
  {
    name: "dragging with Shift where the program tracks the mouse",
    print: `${TEXT}\x1b[?1002h\x1b[?1006h`,
    act: async (user) => {
      await settled();
      await user.drag({ column: 4, row: 0 }, { column: 15, row: 0 }, ["shift"]);
    },
  },
  {
    name: "Cmd and a click on a file where the program tracks the mouse",
    print: "open ./README.md:1 now\x1b[?1000h\x1b[?1006h",
    act: async (user, rig) => {
      await user.mouse("mouseMoved", { column: 8, row: 0 }, { button: "none" });
      await Bun.sleep(200);
      await user.click({ column: 8, row: 0 }, { modifiers: ["meta"] });
      await Bun.sleep(1000);
      const panels = await rig.page.evaluate(() => benchProbe.panels());
      await rig.page.evaluate((keep) => benchProbe.closeAll(keep), [user.id]);
      await Bun.sleep(300);
      return panels.length;
    },
    expected: { seen: 2 },
  },
  {
    name: "the wheel in the alternate screen",
    print: `\x1b[?1049h${TEXT}`,
    act: async (user) => {
      await settled();
      await user.wheel({ column: 10, row: 3 }, 120);
      await user.wheel({ column: 10, row: 3 }, -120);
      await user.wheel({ column: 10, row: 3 }, -20);
      await user.wheel({ column: 10, row: 3 }, -40);
    },
  },
  {
    name: "Option and a click on the line being edited",
    print: "$ some command to edit",
    act: (user) => user.click({ column: 7, row: 0 }, { modifiers: ["alt"] }),
    expected: { received: "\x1b[D".repeat(15) },
  },
  {
    name: "Option and a click on a line below",
    print: `$ a\x1b[3;10H`,
    act: (user) => user.click({ column: 20, row: 4 }, { modifiers: ["alt"] }),
  },
  {
    name: "Option and a click in the alternate screen",
    print: `\x1b[?1049h${TEXT}\x1b[2;12H`,
    act: async (user) => {
      await settled();
      await user.click({ column: 30, row: 0 }, { modifiers: ["alt"] });
      await user.click({ column: 20, row: 1 }, { modifiers: ["alt"] });
      await user.click({ column: 2, row: 1 }, { modifiers: ["alt"] });
    },
    differs: {
      why: "xterm.js never moves left there",
      next: { received: `\x1b[A${"\x1b[C".repeat(25)}${"\x1b[D".repeat(6)}` },
    },
  },
];

/** Every query on its own, from the same place on the screen. */
const queryStep: Step = {
  name: "what a program asks the terminal",
  act: async (user) => {
    const answers: Record<string, string> = {};
    for (const [what, query] of QUERIES) {
      await user.print(`\x1b[5;7H${query}`);
      await Bun.sleep(40);
      answers[what] = await user.received();
    }
    return answers;
  },
};

const scrollSteps: Step[] = [
  {
    name: "small steps of a trackpad",
    print: LINES,
    act: async (user) => {
      // One in each frame: the browser joins those that come together.
      const turn = async (steps: number, delta: number) => {
        for (let step = 0; step < steps; step++) {
          await user.wheel({ column: 5, row: 5 }, delta);
          await Bun.sleep(20);
        }
      };
      await turn(60, -3);
      await settled();
      const up = await user.rows();
      await turn(90, 1);
      await settled();
      return up;
    },
  },
  {
    name: "scrolling with the wheel",
    print: LINES,
    act: async (user) => {
      for (const delta of [-120, -300, -33, -7, 100]) {
        await user.wheel({ column: 5, row: 5 }, delta);
        await settled();
      }
    },
  },
  {
    name: "scrolling with the keyboard",
    print: LINES,
    act: async (user) => {
      await user.key("PageUp", ["shift"]);
      await user.key("PageUp", ["shift"]);
      await user.key("PageUp", ["shift"]);
      await user.key("PageDown", ["shift"]);
      await settled();
    },
  },
  {
    name: "the top of the history",
    print: LINES,
    act: async (user) => {
      await user.key("ArrowUp", ["meta"]);
      await settled();
    },
  },
  {
    name: "the top and back to the bottom",
    print: LINES,
    act: async (user) => {
      await user.key("ArrowUp", ["meta"]);
      await settled();
      await user.key("ArrowDown", ["meta"]);
      await settled();
    },
  },
  {
    name: "output leaves the lines being read where they are",
    print: LINES,
    act: async (user) => {
      await user.wheel({ column: 5, row: 5 }, -600);
      await settled();
      await user.print(
        `\r\n${Array.from({ length: 80 }, (_, line) => `new ${line}`).join("\r\n")}`,
      );
      await settled();
    },
  },
  {
    name: "typing goes back to the bottom",
    print: LINES,
    act: async (user) => {
      await user.wheel({ column: 5, row: 5 }, -600);
      await settled();
      await user.type("a");
      await settled();
    },
  },
  {
    name: "the alternate screen and back",
    print: LINES,
    act: async (user) => {
      await user.print(`\x1b[?1049h\x1b[HFULL SCREEN`);
      await settled();
      const inside = await user.rows();
      await user.print("\x1b[?1049l");
      await settled();
      return inside;
    },
  },
  {
    name: "clearing",
    print: `${LINES}\r\n$ kept`,
    act: async (user) => {
      await user.key("k", ["meta"]);
      await Bun.sleep(300);
      await user.key("ArrowUp", ["meta"]);
      await settled();
    },
  },
];

const search =
  (text: string, ...then: ("next" | "previous")[]) =>
  (user: TerminalUser, rig: Rig) =>
    searchAs(() => user.commit(text), then)(user, rig);
/** Search for what `enter` puts in the find bar. */
const searchAs =
  (enter: (user: TerminalUser) => Promise<unknown>, then: ("next" | "previous")[] = []) =>
  async (user: TerminalUser, rig: Rig) => {
    const status = () => rig.page.evaluate(() => benchProbe.findStatus());
    await user.key("f", ["meta"]);
    await rig.page.waitFor(() => benchProbe.findStatus() !== null, [], { what: "the find bar" });
    await enter(user);
    await Bun.sleep(700);
    const seen = [await status(), await user.rows()];
    for (const direction of then) {
      await user.key("Enter", direction === "previous" ? ["shift"] : []);
      await Bun.sleep(300);
      seen.push(await status(), await user.rows());
    }
    await user.key("Escape");
    await Bun.sleep(200);
    return [...seen, await status()];
  };
const searchSteps: Step[] = [
  { name: "a search over the history", print: LINES, act: search("line 12", "next", "next") },
  { name: "a search backwards", print: LINES, act: search("line 1", "previous", "previous") },
  { name: "a search for what is not there", print: LINES, act: search("nowhere") },
  // Each letter moves the view to what it finds, also when the next comes first.
  { name: "a search typed fast", print: LINES, act: searchAs((user) => user.type("nowhere")) },
  {
    name: "a search across a wrap",
    print: `${"x".repeat(115)} needle in the hay`,
    act: search("needle in the", "next"),
    differs: {
      why: "xterm.js now and then copies all but the match",
      next: { copied: "needle in the" },
    },
  },
  { name: "a search for wide characters", print: TEXT, act: search("字か", "next") },
  { name: "a search in another case", print: TEXT, act: search("QUICK") },
];

const layoutSteps: Step[] = [
  {
    name: "pointing at links",
    print: "see https://example.test/page and ./README.md:1 or plain words",
    act: async (user) => {
      const shapes = [];
      for (const column of [1, 10, 38, 55]) {
        await user.mouse("mouseMoved", { column, row: 0 }, { button: "none" });
        await Bun.sleep(150);
        shapes.push((await user.pointerShape({ column, row: 0 })) === "pointer");
      }
      return shapes;
    },
    expected: { seen: [false, true, true, false] },
  },
  {
    name: "pointing at a hyperlink",
    print: "a \x1b]8;;https://example.test\x07named link\x1b]8;;\x07 here",
    act: async (user) => {
      const shapes = [];
      for (const column of [0, 5, 14]) {
        await user.mouse("mouseMoved", { column, row: 0 }, { button: "none" });
        await Bun.sleep(150);
        shapes.push((await user.pointerShape({ column, row: 0 })) === "pointer");
      }
      return shapes;
    },
    expected: { seen: [false, true, false] },
  },
  {
    name: "a resize that wraps lines again",
    print: TEXT,
    act: async (user, rig) => {
      await rig.page.send("Emulation.setDeviceMetricsOverride", {
        width: 700,
        height: 500,
        deviceScaleFactor: 0,
        mobile: false,
      });
      await Bun.sleep(600);
      const narrow = await user.rows();
      await rig.page.send("Emulation.clearDeviceMetricsOverride");
      await Bun.sleep(600);
      return narrow;
    },
  },
  {
    name: "clicking a file's link",
    print: "open ./README.md:1 now",
    act: async (user, rig) => {
      await user.mouse("mouseMoved", { column: 8, row: 0 }, { button: "none" });
      await Bun.sleep(200);
      await user.click({ column: 8, row: 0 }, { modifiers: ["meta"] });
      await Bun.sleep(1000);
      const panels = await rig.page.evaluate(() => benchProbe.panels());
      await rig.page.evaluate((keep) => benchProbe.closeAll(keep), [user.id]);
      await Bun.sleep(300);
      return panels.length;
    },
    expected: { seen: 2 },
  },
];

const STEPS = [
  ...keySteps,
  ...inputMethodSteps,
  ...selectionSteps,
  ...mouseSteps,
  queryStep,
  ...scrollSteps,
  ...searchSteps,
  ...layoutSteps,
].filter(({ name }) => !values.only || name.includes(values.only));

async function run({ print, act }: Step, user: TerminalUser, rig: Rig): Promise<Outcome> {
  await user.mouse("mouseMoved", { column: 2, row: 12 }, { button: "none" });
  await user.print(`\x1bc${print ?? ""}`);
  await rig.focus(user.id);
  await settled();
  await user.received();
  const seen = await act(user, rig);
  await settled();
  return {
    received: await user.received(),
    copied: await user.copied(),
    rows: (await user.rows()).map((row) => row.trimEnd()),
    seen: seen ?? null,
  };
}

const window = { width: 1100, height: 640 };
const rigs: Rig[] = [];
let failures = 0;
try {
  const today = await Rig.start({ path: "xterm", instance: 3030, window });
  rigs.push(today);
  const next = await Rig.start({ path: "screens", instance: 3031, window });
  rigs.push(next);
  await Bun.sleep(1500);
  const ratio = await next.page.evaluate(() => devicePixelRatio);
  const cell = await next.drawing.evaluate((scale) => benchProbe.cellSize(scale), ratio);
  const users = await Promise.all(
    rigs.map(async (rig) => new TerminalUser(rig, (await rig.terminalIds())[0]!, cell)),
  );
  const show = (value: unknown) => JSON.stringify(value)?.slice(0, 700);
  for (const step of STEPS) {
    const problems: string[] = [];
    try {
      const [before, after] = await Promise.all([
        run(step, users[0]!, today),
        run(step, users[1]!, next),
      ]);
      const wanted = { ...before, ...step.expected, ...step.differs?.next };
      for (const part of ["received", "copied", "rows", "seen"] as const) {
        if (!Bun.deepEquals(after[part], wanted[part])) {
          problems.push(`${part}: ${show(after[part])}\n      wanted ${show(wanted[part])}`);
        }
        const known = step.expected?.[part];
        if (known !== undefined && !Bun.deepEquals(before[part], known)) {
          problems.push(`xterm.js too, ${part}: ${show(before[part])}`);
        }
      }
    } catch (error) {
      problems.push(String(error));
    }
    if (problems.length > 0) failures++;
    const note = step.differs ? ` (on purpose unlike xterm.js: ${step.differs.why})` : "";
    console.log(`${problems.length ? "FAIL" : "ok  "}  ${step.name}${note}`);
    for (const problem of problems) console.log(`    ${problem}`);
  }
} finally {
  await Promise.all(rigs.map((rig) => rig.stop()));
}
console.log(failures === 0 ? `All ${STEPS.length} steps pass.` : `${failures} steps fail.`);
process.exit(failures === 0 ? 0 : 1);
