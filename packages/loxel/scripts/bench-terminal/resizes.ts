/**
 * Resizes terminals every way a user can, and judges each frame the window presents meanwhile: text
 * keeps its size, nothing flashes, and the terminal follows its panel (docs/TERMINAL_BENCHMARK.md).
 * A shell's terminal and one with a program that draws full screens are beside each other.
 *
 *   bun scripts/bench-terminal/resizes.ts [--path screens|xterm] [--gpu webgpu|webgl2]
 *     [--latency 0|200] [--program alternate|normal] [--only drag,split] [--verbose] [--instance 3060]
 *
 * Without `--gpu`, `--latency` and `--program` it runs every combination, one after the other.
 */
import { parseArgs } from "node:util";

import { DEFAULT_FONT_SETTINGS } from "../../src/lib/font-settings";
import type { SeenCell } from "./frame-reader";
import { FrameRecorder, judge, PATTERN_COLORS } from "./frames";
import type { PageProbe, SizeChange } from "./page-probe";
import { PanelUser } from "./panel-user";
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
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & WorkerProbe;

const { values } = parseArgs({
  options: {
    path: { type: "string", default: "screens" },
    gpu: { type: "string" },
    latency: { type: "string" },
    program: { type: "string" },
    only: { type: "string" },
    instance: { type: "string", default: "3060" },
    dump: { type: "boolean", default: false },
    /** A file for what each resize did. */
    json: { type: "string" },
    /** A folder for pictures of frames in which text is off its cells. */
    pictures: { type: "string" },
    verbose: { type: "boolean", default: false },
  },
});

const isWanted = (action: string) => !values.only || values.only.split(",").includes(action);

/** Frames of the display a picture may be behind its panel, and how late the last size may come. */
const MAX_AGE = 2;
const MAX_SIZE_DELAY_MS = 1000 / 60;
/** Kept free at the right of a terminal, in CSS pixels. */
const SCROLLBAR = 14;
const PROGRAM = { delayMs: 15, gapMs: 12 };

interface Case {
  gpu: string;
  latency: number;
  /** Whether the program has a screen of its own, or draws on the normal one as agents do. */
  isAlternate: boolean;
  instance: number;
}

/** What is done to the panels, and whether their sizes only go one way. */
interface Resize {
  isOneWay: boolean;
  /** Whether the cells get another size with it, all at once. */
  isFont?: boolean;
  isDisplay?: boolean;
  run: (context: Context) => Promise<unknown>;
}

interface Context {
  rig: Rig;
  user: PanelUser;
  /** The terminal on the left. */
  shell: string;
}

const drag = (by: number, steps: number) => (context: Context) =>
  context.user.dragBorder(context.shell, by, steps);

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

const FONT_SIZE = 13;
const LARGER_FONT = 16;
const setFontSize = (rig: Rig, size: number) =>
  rig.putSettings(rig.options.path, {
    fonts: { ...DEFAULT_FONT_SETTINGS, terminal: { family: null, size } },
  });

/** As when the window moves to a display with `ratio` pixels to a CSS pixel; 0 for its own. */
const setDisplay = (rig: Rig, ratio: number) =>
  ratio === 0
    ? rig.page.send("Emulation.clearDeviceMetricsOverride")
    : rig.page.send("Emulation.setDeviceMetricsOverride", {
        width: 0,
        height: 0,
        deviceScaleFactor: ratio,
        mobile: false,
      });

const RESIZES: Record<string, Resize> = {
  "drag-narrower": { isOneWay: true, run: drag(-260, 60) },
  "drag-wider": { isOneWay: true, run: drag(260, 60) },
  "drag-fast": { isOneWay: true, run: drag(-240, 6) },
  "drag-back": { isOneWay: true, run: drag(240, 6) },
  window: { isOneWay: false, run: resizeWindow },
  maximize: { isOneWay: true, run: ({ user }) => user.toggleMaximized() },
  restore: { isOneWay: true, run: ({ user }) => user.toggleMaximized() },
  split: { isOneWay: true, run: ({ user }) => user.split("Down") },
  close: { isOneWay: true, run: ({ user }) => user.closeTab() },
  // Wider and lower at once: lines at the top go and can come back.
  "move-down": { isOneWay: false, run: ({ user }) => user.split("Down", true) },
  // Settings are shared between windows, so this is what one shows when another changes the font.
  "font-larger": { isOneWay: false, isFont: true, run: ({ rig }) => setFontSize(rig, LARGER_FONT) },
  "font-smaller": { isOneWay: false, isFont: true, run: ({ rig }) => setFontSize(rig, FONT_SIZE) },
  "display-fewer-pixels": {
    isOneWay: false,
    isDisplay: true,
    run: ({ rig }) => setDisplay(rig, 1),
  },
  "display-more-pixels": { isOneWay: false, isDisplay: true, run: ({ rig }) => setDisplay(rig, 0) },
  "move-back": { isOneWay: true, run: ({ user }) => user.moveTab("Up") },
};

/** What one resize did to one terminal. */
interface Outcome {
  label: string;
  /** Frames that were wrong, and whether the last one was not the host's screen. */
  wrong: number;
  /** How many frames old the size drawn was, p95. */
  behind: number;
  /** From the last change of size to the program having it, less the way there. */
  lastSizeMs: number;
  passes: boolean;
}

async function runCase({ gpu, latency, isAlternate, instance }: Case): Promise<Outcome[]> {
  const path = values.path as TerminalPath;
  const name = `${gpu} +${latency} ms`;
  const programName = isAlternate ? "program" : "program on the normal screen";
  const outcomes: Outcome[] = [];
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
    const user = new PanelUser(rig);
    await user.split("Right");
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
    await rig.host.draw([program], { ...PROGRAM, isAlternate });
    await Bun.sleep(800);
    /** The size of a cell in a frame, as terminals are drawn now for this many pixels a CSS pixel. */
    const cellNow = async (drawnFor: number): Promise<SeenCell> => {
      const { width, height } = await rig.drawing.evaluate(
        (dpr) => benchProbe.cellSize(dpr),
        drawnFor,
      );
      return { width: width * ratio, height: height * ratio, scrollbar: SCROLLBAR * ratio };
    };
    const cell = await cellNow(ratio);
    const usual = [cell];
    const withFont = [...usual];
    const withDisplay = [...usual];
    if (isWanted("font-larger")) {
      await setFontSize(rig, LARGER_FONT);
      await Bun.sleep(500 + latency * 2);
      withFont.push(await cellNow(ratio));
      await setFontSize(rig, FONT_SIZE);
      await Bun.sleep(500 + latency * 2);
    }
    if (isWanted("display-fewer-pixels")) {
      await setDisplay(rig, 1);
      await Bun.sleep(500 + latency * 2);
      withDisplay.push(await cellNow(1));
      await setDisplay(rig, 0);
      await Bun.sleep(500 + latency * 2);
    }
    const recorder = await FrameRecorder.start(rig, [shell, program]);
    await rig.focus(shell);
    const context: Context = { rig, user, shell };
    for (const [action, { run, isOneWay, isFont, isDisplay }] of Object.entries(RESIZES)) {
      if (!isWanted(action)) continue;
      const cells = isFont ? withFont : isDisplay ? withDisplay : usual;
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
          if (values.verbose && terminals[0] && !told[0]!.endsWith("ok"))
            console.log(terminals[0].rows.slice(0, 8).join("\n"));
        }
      }
      for (const [index, id] of [shell, program].entries()) {
        const verdict = judge(frames, index, { cells, isOneWay, isShell: index === 0 });
        const { problems, ages } = verdict;
        const last = recorded.frames.at(-1)?.terminals[index] ?? null;
        const age = ages.length ? percentile(ages, 95) : 0;
        let wrongFrames = problems.length;
        if (age > MAX_AGE) problems.push(`drawn ${age} frames behind its panel (p95)`);
        const isResized = after[id]!.resizes > before[id]!.resizes;
        const changedAt = lastChange(sizes[id]!, size);
        // Of the font or the display, only when the program got the size is known.
        const isPanel = !isFont && !isDisplay;
        const delay = isResized && isPanel ? after[id]!.resizedAt - changedAt - latency / 2 : 0;
        if (index === 0 && !isResized && !isDisplay) problems.push("the program got no new size");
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
          wrongFrames++;
          problems.push(`row ${wrong} ends as "${shown[wrong]}", not "${wanted[wrong]}"`);
        }
        const label = `${name} ${action} ${index === 0 ? "shell" : programName}`;
        const resizes = after[id]!.resizes - before[id]!.resizes;
        console.log(
          `${problems.length ? "FAIL" : "ok  "} ${label}: ${verdict.frames} frames${skipped ? ` (${skipped} scaled by the recording)` : ""}, ${ages.length} changing, ` +
            `${age} behind, ${resizes} sizes sent, last after ${delay.toFixed(1)} ms`,
        );
        const told = values.verbose ? problems : problems.slice(0, 4);
        for (const problem of told) console.log(`       ${problem}`);
        if (problems.length > told.length)
          console.log(`       and ${problems.length - told.length} more`);
        outcomes.push({
          label,
          wrong: wrongFrames,
          behind: age,
          lastSizeMs: delay,
          passes: problems.length === 0,
        });
      }
    }
    await recorder.stop();
  } finally {
    await rig.stop();
  }
  return outcomes;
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
const cases = (values.gpu ? [values.gpu] : ["webgpu", "webgl2"])
  .flatMap((gpu) =>
    (values.latency ? [Number(values.latency)] : [0, 200]).map((latency) => ({ gpu, latency })),
  )
  .flatMap((one) =>
    (values.program ? [values.program] : ["alternate", "normal"]).map((screen) => ({
      ...one,
      isAlternate: screen === "alternate",
    })),
  );
const outcomes: Outcome[] = [];
for (const one of cases) outcomes.push(...(await runCase({ ...one, instance })));
if (values.json) await Bun.write(values.json, JSON.stringify(outcomes, null, 2));
const failed = outcomes.filter(({ passes }) => !passes).length;
console.log(failed ? `${failed} of ${outcomes.length} FAILED` : "All resizes are right");
process.exit(failed ? 1 : 0);
