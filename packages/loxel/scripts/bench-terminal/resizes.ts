/**
 * Resizes terminals every way a user can, and judges each frame the window presents meanwhile: text
 * keeps its size, nothing flashes, and the terminal follows its panel (docs/TERMINAL_BENCHMARK.md).
 * A shell's terminal and one with a program that draws full screens are beside each other.
 *
 *   bun scripts/bench-terminal/resizes.ts [--path screens|xterm] [--gpu webgpu|webgl2]
 *     [--latency 0|200] [--only drag,split] [--verbose] [--instance 3060]
 *
 * Without `--gpu` and `--latency` it runs all four combinations, one after the other.
 */
import { parseArgs } from "node:util";

import type { DrawSpec } from "./bench-host-api";
import { FrameRecorder, judge, PATTERN_COLORS } from "./frames";
import type { PageProbe, SizeChange } from "./page-probe";
import {
  lineOfCells,
  OUTPUT_LINES,
  outputLength,
  patternLine,
  problemWithOutput,
  PROMPT,
} from "./pattern";
import { Rig, type TerminalPath } from "./rig";
import { setDistance } from "./scenarios";
import { percentile } from "./statistics";
import { type Modifier, TerminalUser } from "./user-input";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

const { values } = parseArgs({
  options: {
    path: { type: "string", default: "screens" },
    gpu: { type: "string" },
    latency: { type: "string" },
    only: { type: "string" },
    instance: { type: "string", default: "3060" },
    dump: { type: "boolean", default: false },
    /** A folder for pictures of frames in which text is off its cells. */
    pictures: { type: "string" },
    verbose: { type: "boolean", default: false },
  },
});

/** Frames of the display a picture may be behind its panel, and how late the last size may come. */
const MAX_AGE = 2;
const MAX_SIZE_DELAY_MS = 1000 / 60;
/** Kept free at the right of a terminal, in CSS pixels. */
const SCROLLBAR = 14;
const PROGRAM: DrawSpec = { isAlternate: true, delayMs: 15, gapMs: 12 };

interface Case {
  gpu: string;
  latency: number;
  instance: number;
}

/** What is done to the panels, and whether their sizes only go one way. */
interface Resize {
  isOneWay: boolean;
  run: (context: Context) => Promise<unknown>;
}

interface Context {
  rig: Rig;
  /** Move the mouse in `steps` from where it is. */
  move: (to: { x: number; y: number }, steps: number) => Promise<void>;
  mouse: (type: "mousePressed" | "mouseReleased") => Promise<void>;
  sash: () => Promise<{ x: number; y: number }>;
  press: (key: string, modifiers: Modifier[]) => Promise<void>;
}

const drag = (by: number, steps: number) => async (context: Context) => {
  const { x, y } = await context.sash();
  await context.move({ x, y }, 1);
  await context.mouse("mousePressed");
  await context.move({ x: x + by, y }, steps);
  await context.mouse("mouseReleased");
};

/** The window's sizes as it gets smaller and comes back: one that stays smaller is recorded scaled. */
const WINDOW_SIZES = [1, 2, 3, 4, 5, 4, 3, 2, 1, 0].map((step) => ({
  width: 1200 - step * 40,
  height: 800 - step * 32,
}));

const resizeWindow = ({ rig }: Context) =>
  rig.app.main.evaluate(async ({ BrowserWindow }, sizes) => {
    const window = BrowserWindow.getAllWindows().find(
      ({ webContents }) => !webContents.getURL().endsWith("/frame-recorder"),
    );
    for (const { width, height } of sizes) {
      window!.setContentSize(width, height);
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 16);
      });
    }
  }, WINDOW_SIZES);

const RESIZES: Record<string, Resize> = {
  "drag-narrower": { isOneWay: true, run: drag(-260, 60) },
  "drag-wider": { isOneWay: true, run: drag(260, 60) },
  "drag-fast": { isOneWay: true, run: drag(-240, 6) },
  "drag-back": { isOneWay: true, run: drag(240, 6) },
  window: { isOneWay: false, run: resizeWindow },
  maximize: { isOneWay: true, run: ({ press }) => press("Enter", ["ctrl", "shift"]) },
  restore: { isOneWay: true, run: ({ press }) => press("Enter", ["ctrl", "shift"]) },
  split: {
    isOneWay: true,
    run: async ({ press }) => {
      await press("\\", ["meta"]);
      await press("ArrowDown", []);
    },
  },
  close: { isOneWay: true, run: ({ press }) => press("w", ["meta"]) },
  "move-down": {
    isOneWay: true,
    run: async ({ press }) => {
      await press("\\", ["meta"]);
      await press("ArrowDown", ["shift"]);
    },
  },
  "move-back": { isOneWay: true, run: ({ press }) => press("ArrowUp", ["ctrl", "meta"]) },
};

async function runCase({ gpu, latency, instance }: Case): Promise<string[]> {
  const path = values.path as TerminalPath;
  const name = `${gpu} +${latency} ms`;
  const failures: string[] = [];
  const rig = await Rig.start({
    path,
    instance,
    window: { width: 1200, height: 800 },
    remote: latency > 0,
    switches: [
      // Else the app's pixel ratio goes up while its window is smaller than the frames may be.
      `--disable-features=${["WebContentsCaptureHiDpi", ...(gpu === "webgl2" ? ["WebGPUService", "WebGPU"] : [])].join(",")}`,
      ...(gpu === "webgl2" ? ["--disable-webgpu"] : []),
    ],
  });
  try {
    const [shell] = (await rig.terminalIds()) as [string];
    await rig.focus(shell);
    const ratio = await rig.page.evaluate(() => devicePixelRatio);
    const size = await rig.drawing.waitFor((dpr) => benchProbe.cellSize(dpr), [ratio], {
      what: "the font",
    });
    const user = new TerminalUser(rig, shell, size);
    await user.key("\\", ["meta"]);
    await user.key("ArrowRight");
    await rig.page.waitFor(() => benchProbe.terminalIds().length === 2, [], { what: "a split" });
    const program = (await rig.terminalIds()).find((id) => id !== shell)!;
    await rig.host.waitFor([program]);
    if (latency > 0) await setDistance(rig, shell, latency, 0);
    await rig.host.emit([shell], `${PATTERN_COLORS}\x1b[2J\x1b[H`);
    await rig.host.emit([program], PATTERN_COLORS);
    for (let line = 0; line < OUTPUT_LINES; line++) {
      await rig.host.emit([shell], `${patternLine(line, outputLength(line))}\r\n`);
    }
    await rig.host.emit([shell], PROMPT);
    await rig.host.draw([program], PROGRAM);
    await Bun.sleep(800);
    const cells = [{ width: size.width * ratio, height: size.height * ratio }];
    const recorder = await FrameRecorder.start(rig, [shell, program]);
    await rig.focus(shell);
    const at = { x: 0, y: 0 };
    let isHeld = false;
    const mouse = async (type: string) => {
      if (type !== "mouseMoved") isHeld = type === "mousePressed";
      await rig.page.send("Input.dispatchMouseEvent", {
        type,
        ...at,
        button: isHeld || type !== "mouseMoved" ? "left" : "none",
        buttons: isHeld ? 1 : 0,
        clickCount: type === "mouseMoved" ? 0 : 1,
      });
    };
    const context: Context = {
      rig,
      mouse,
      move: async (to, steps) => {
        const from = { ...at };
        for (let step = 1; step <= steps; step++) {
          at.x = Math.round(from.x + ((to.x - from.x) * step) / steps);
          at.y = Math.round(from.y + ((to.y - from.y) * step) / steps);
          await mouse("mouseMoved");
          await Bun.sleep(8);
        }
      },
      sash: () => rig.page.evaluate((left) => benchProbe.sashBeside(left), shell),
      press: (key, modifiers) => user.key(key, modifiers),
    };
    for (const [action, { run, isOneWay }] of Object.entries(RESIZES)) {
      if (values.only && !values.only.split(",").includes(action)) continue;
      await rig.page.evaluate((terminals) => benchProbe.watchSizes(terminals), [shell, program]);
      const before = (await rig.host.stats()).sessions;
      const recorded = await recorder.record(
        cells,
        () => run(context),
        () => Bun.sleep(600 + latency * 3),
        {
          pictures: values.pictures && `${values.pictures}/${gpu}-${latency}-${action}`,
          windows: WINDOW_SIZES.map(({ width, height }) => ({
            width: width * ratio,
            height: height * ratio,
          })),
        },
      );
      // The left terminal stays where it is while the window is resized, but in a scaled frame. Once
      // the recording scales, only the last frame is the window's own again.
      const left = recorded.frames[0]?.terminals[0]?.room.left ?? 0;
      const scaledFrom = recorded.frames.findIndex(
        ({ at, terminals }) =>
          at > (recorded.scaledAt ?? Infinity) ||
          Math.abs((terminals[0]?.room.left ?? 0) - left) > 1,
      );
      const isWindow = action === "window" && scaledFrom >= 0;
      const frames = isWindow ? recorded.frames.slice(0, scaledFrom - 1) : recorded.frames;
      const skipped = recorded.skipped + recorded.frames.length - frames.length;
      const after = (await rig.host.stats()).sessions;
      const sizes = await rig.page.evaluate(() => benchProbe.takeSizes());
      const screens = await rig.host.screens([shell, program]);
      if (values.dump) {
        for (const [frame, { at, terminals }] of frames.entries()) {
          const told = terminals.map((seen) => {
            if (!seen) return "-";
            const { room, error, rows } = seen;
            const cols = Math.floor((room.width - SCROLLBAR * ratio + 0.5) / cells[0]!.width);
            const lines = rows.flatMap((row) => lineOfCells(row) ?? []);
            return `${room.width}x${room.height} ${cols}x${rows.length} off ${error} lines ${lines[0]}..${lines.at(-1)} ${problemWithOutput(rows, cols) ?? "ok"}`;
          });
          console.log(`  ${frame} ${at.toFixed(0)} | ${told.join(" | ")}`);
          if (terminals[0] && !told[0]!.endsWith("ok"))
            console.log(terminals[0].rows.slice(0, 8).join("\n"));
        }
      }
      for (const [index, id] of [shell, program].entries()) {
        const verdict = judge(frames, index, {
          cells,
          scrollbar: SCROLLBAR * ratio,
          isOneWay,
          isShell: index === 0,
        });
        const { problems, ages } = verdict;
        const last = recorded.frames.at(-1)?.terminals[index] ?? null;
        const age = ages.length ? percentile(ages, 95) : 0;
        if (age > MAX_AGE) problems.push(`drawn ${age} frames behind its panel (p95)`);
        const isResized = after[id]!.resizes > before[id]!.resizes;
        const changedAt = lastChange(sizes[id]!, size);
        const delay = isResized ? after[id]!.resizedAt - changedAt - latency / 2 : 0;
        if (index === 0 && !isResized) problems.push("the program got no new size");
        if (delay > MAX_SIZE_DELAY_MS) {
          problems.push(`the last size reached the program after ${delay.toFixed(1)} ms`);
        }
        const wanted = screens[index]!.rows.map((row) =>
          row.replaceAll("\u2588", "1").replaceAll(" ", "0").replace(/0+$/, ""),
        );
        const shown = last?.rows.map((row) => row.replace(/0+$/, "")) ?? [];
        // Behind a maximized one, there is none.
        const wrong = !last
          ? -1
          : wanted.findIndex(
              (row, line) => !row.startsWith(shown[line] ?? "?") || (shown[line] ?? "") !== row,
            );
        if (wrong >= 0) {
          problems.push(`row ${wrong} ends as "${shown[wrong]}", not "${wanted[wrong]}"`);
        }
        const label = `${name} ${action} ${index === 0 ? "shell" : "program"}`;
        const resizes = after[id]!.resizes - before[id]!.resizes;
        console.log(
          `${problems.length ? "FAIL" : "ok  "} ${label}: ${verdict.frames} frames${skipped ? ` (${skipped} scaled by the recording)` : ""}, ${ages.length} changing, ` +
            `${age} behind, ${resizes} sizes sent, last after ${delay.toFixed(1)} ms`,
        );
        const told = values.verbose ? problems : problems.slice(0, 4);
        for (const problem of told) console.log(`       ${problem}`);
        if (problems.length > told.length)
          console.log(`       and ${problems.length - told.length} more`);
        if (problems.length) failures.push(label);
      }
    }
    await recorder.stop();
  } finally {
    await rig.stop();
  }
  return failures;
}

/** When a panel got the size in cells that it ended with. */
function lastChange(changes: readonly SizeChange[], cell: { width: number; height: number }) {
  const cellsAt = ({ width, height }: SizeChange) =>
    `${Math.floor((width - SCROLLBAR) / cell.width)}x${Math.floor(height / cell.height)}`;
  const last = cellsAt(changes.at(-1)!);
  let at = changes.length - 1;
  while (at > 0 && cellsAt(changes[at - 1]!) === last) at--;
  return changes[at]!.at;
}

const instance = Number(values.instance);
const cases = (values.gpu ? [values.gpu] : ["webgpu", "webgl2"]).flatMap((gpu) =>
  (values.latency ? [Number(values.latency)] : [0, 200]).map((latency) => ({ gpu, latency })),
);
const failures: string[] = [];
for (const one of cases) failures.push(...(await runCase({ ...one, instance })));
console.log(failures.length ? `${failures.length} FAILED` : "All resizes are right");
process.exit(failures.length ? 1 : 0);
