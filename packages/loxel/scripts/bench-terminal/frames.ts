/**
 * Every frame a window of the app presents while something is done in it, and what was wrong with
 * the terminals in them: text of another size, a blank or an older picture between good ones, or a
 * size the panel no longer has.
 */
import { join } from "node:path";

import { demoServer } from "../demo/demo-app";
import { CdpTarget } from "./cdp";
import type { FrameReader, ReaderOptions, SeenFrame, SeenTerminal } from "./frame-reader";
import { lineOfCells, problemWithOutput, rowsOfPicture } from "./pattern";
import type { Rig } from "./rig";

declare const frameReader: FrameReader;

/** How bright the padding of the terminals watched is, as CSS and in the frames. */
const PADDINGS = [
  { css: "#808080", luma: 126 },
  { css: "#a8a8a8", luma: 160 },
  { css: "#c8c8c8", luma: 188 },
];
/** Gives a terminal the colors the frames are read by: its background, and a cursor as dark. */
export const PATTERN_COLORS =
  "\x1b]11;#303030\x07\x1b]12;#303030\x07\x1b[37m\x1b]10;#ffffff\x07\x1b[39m";

export class FrameRecorder {
  private constructor(
    private readonly rig: Rig,
    private readonly window: CdpTarget,
    /** How many terminals are told apart. */
    private readonly count: number,
    private readonly size: { width: number; height: number; padding: number },
  ) {}

  /**
   * Get ready to record terminals `ids`, whose panels get a padding each can be told by. Tabs of one
   * group, of which one is on screen at a time, are taken for one (`isOneGroup`).
   */
  static async start(
    rig: Rig,
    ids: readonly string[],
    { isOneGroup = false } = {},
  ): Promise<FrameRecorder> {
    const known = new Set(await rig.app.windows());
    const url = `${demoServer(rig.options.instance)}/frame-recorder`;
    await rig.app.main.evaluate(({ BrowserWindow, session }, address) => {
      const [watched] = BrowserWindow.getAllWindows();
      const own = session.fromPartition("frame-recorder");
      own.setDisplayMediaRequestHandler((_request, callback) =>
        callback({ video: watched!.webContents.mainFrame }),
      );
      // Any page of this machine will do: only such may record.
      own.protocol.handle(
        "http",
        () =>
          new Response("<!doctype html><title>recorder</title>", {
            headers: { "content-type": "text/html" },
          }),
      );
      const recorder = new BrowserWindow({
        show: false,
        width: 200,
        height: 200,
        webPreferences: { session: own, backgroundThrottling: false },
      });
      void recorder.loadURL(address);
    }, url);
    const window = await rig.app.newWindow(known);
    await window.waitFor(() => document.title === "recorder", [], { what: "the recorder" });
    const { outputs } = await Bun.build({
      entrypoints: [join(import.meta.dirname, "frame-reader.ts")],
      target: "browser",
      format: "iife",
    });
    await window.evaluateSource(await outputs[0]!.text());
    await rig.page.evaluate(
      (terminals) => {
        const style = document.createElement("style");
        style.textContent = terminals
          .map(
            ({ id, css }) =>
              `[data-terminal-id="${id}"] > div:first-child { background: ${css} !important; }
               [data-terminal-id="${id}"] > div:first-child > div { background: #000 !important; }`,
          )
          .join("\n");
        document.head.append(style);
      },
      ids.map((id, index) => ({ id, css: PADDINGS[isOneGroup ? 0 : index]!.css })),
    );
    // Of the display's own pixels: a frame for another display is scaled to as many.
    const size = await rig.page.evaluate(() => ({
      width: Math.round(innerWidth * devicePixelRatio),
      height: Math.round(innerHeight * devicePixelRatio),
      padding: Math.round(12 * devicePixelRatio),
    }));
    return new FrameRecorder(rig, window, isOneGroup ? 1 : ids.length, size);
  }

  /** Record what is presented from before `action` until `settle` is done. */
  async record(
    cells: ReaderOptions["cells"],
    action: () => Promise<unknown>,
    settle: () => Promise<unknown>,
    {
      pictures,
      windows = [],
    }: {
      /** A folder for pictures of frames that are wrong. */
      pictures?: string | undefined;
      /** The sizes the window goes through, where it is resized itself. */
      windows?: readonly { width: number; height: number }[];
    } = {},
  ): Promise<{ frames: SeenFrame[]; skipped: number; scaledAt: number | null }> {
    const { size } = this;
    const paddings = PADDINGS.slice(0, this.count).map(({ luma }) => luma);
    await this.window.evaluate((options) => frameReader.start(options), {
      ...size,
      paddings,
      cells,
      keepsPictures: pictures !== undefined,
      windows: [size, ...windows],
    });
    try {
      await action();
      await settle();
    } finally {
      // The recording can miss the last change before nothing moves: two more make up for it.
      for (const isShown of [true, false]) {
        await this.rig.page.evaluate((shown) => {
          const dot = document.querySelector("#recorded") ?? document.createElement("div");
          dot.id = "recorded";
          dot.setAttribute("style", "position:fixed;top:0;left:0;width:1px;height:1px");
          (dot as HTMLElement).style.background = shown ? "#000" : "transparent";
          document.body.append(dot);
        }, isShown);
        await Bun.sleep(80);
      }
    }
    const frames = await this.window.evaluate(() => frameReader.stop());
    if (pictures) {
      for (const { frame, png } of await this.window.evaluate(() => frameReader.pictures())) {
        await Bun.write(join(pictures, `${frame}.png`), Buffer.from(png, "base64"));
      }
    }
    return { frames, ...(await this.window.evaluate(() => frameReader.scaled())) };
  }

  async stop(): Promise<void> {
    await this.rig.app.main.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (window.webContents.getURL().endsWith("/frame-recorder")) window.destroy();
      }
    });
  }
}

/** What the frames of one action show of one terminal. */
export interface Verdict {
  frames: number;
  /** Everything that must not be, a sentence each. */
  problems: string[];
  /** How many frames old the size drawn was, in each frame while it changed. */
  ages: number[];
  last: SeenTerminal | null;
}

export interface Expectation {
  cells: ReaderOptions["cells"];
  /** Whether the size only goes one way, so that no line may go and come back. */
  isOneWay: boolean;
  /** Whether its lines are a shell's, which are wrapped at once, or a program's, which are not. */
  isShell: boolean;
}

const ALLOWED_ERROR = 1.5;
/** For how many frames a panel may crop the last picture. */
const MAX_CROPPED = 2;

export function judge(
  frames: readonly SeenFrame[],
  index: number,
  { cells, isOneWay, isShell }: Expectation,
): Verdict {
  const problems: string[] = [];
  const seen = frames.flatMap(({ at, terminals }) => {
    const terminal = terminals[index];
    return terminal ? [{ at, terminal }] : [];
  });
  const fits = ({ room, cell }: SeenTerminal) => ({
    cols: Math.floor((room.width - cells[cell]!.scrollbar + 0.5) / cells[cell]!.width),
    rows: Math.floor((room.height + 0.5) / cells[cell]!.height),
  });
  const ages: number[] = [];
  const linesIn = (terminal: SeenTerminal) =>
    new Set(terminal.rows.flatMap((row) => lineOfCells(row) ?? []));
  const lines = seen.map(({ terminal }) => linesIn(terminal));
  /** When each line was last shown, by frame. */
  const lastShown = new Map<number, number>();
  for (const [frame, { at, terminal }] of seen.entries()) {
    const when = `frame ${frame} (${at.toFixed(0)} ms)`;
    if (terminal.isCovered) {
      lastShown.clear();
      continue;
    }
    if (terminal.error > ALLOWED_ERROR) {
      problems.push(`${when}: text is ${terminal.error.toFixed(1)} px off its cells`);
    }
    if (!terminal.rows.some((row) => row.includes("1"))) problems.push(`${when}: blank`);
    for (const line of lines[frame]!) {
      const before = lastShown.get(line);
      const gap = before === undefined ? 0 : frame - before - 1;
      // A terminal that got fewer rows cuts some off until it is drawn at that size, a shell's at
      // once and a program's when the program does; and one that gets more may be drawn with them
      // before the page has the room.
      const hadRows = before === undefined ? 0 : fits(seen[before]!.terminal).rows;
      const around = seen.slice(before ?? frame, frame + 1 + (isShell ? MAX_CROPPED : 0));
      const isCropped = around.some(({ terminal: other }) =>
        isShell ? fits(other).rows !== hadRows : fits(other).rows < hadRows,
      );
      const isAllowed = isCropped && (!isShell || gap <= MAX_CROPPED);
      if (gap > 0 && !isAllowed && (isOneWay || gap === 1)) {
        problems.push(`${when}: line ${line} is back after ${gap} frames without it`);
      }
      lastShown.set(line, frame);
    }
    if (!isShell) continue;
    // While the size changes, and until the picture has the last one.
    const near = (by: number) =>
      seen.slice(Math.max(0, frame - by), frame + by + 1).map((other) => fits(other.terminal));
    const isChanging = new Set(near(3).map(({ cols, rows }) => `${cols}x${rows}`)).size > 1;
    const { cols } = fits(terminal);
    const problem =
      problemWithOutput(terminal.rows, cols) ??
      (rowsOfPicture(terminal.rows, cols) === null ? null : "the prompt is not in view");
    if (!isChanging && problem === null) continue;
    // The picture can also be ahead of the page it is in, or of a size between two frames.
    const drawn = Array.from({ length: seen.length }, (_, by) => by).find((by) => {
      const sizes = near(by);
      const [widths, heights] = [sizes.map((size) => size.cols), sizes.map((size) => size.rows)];
      for (let wide = Math.min(...widths); wide <= Math.max(...widths); wide++) {
        if (problemWithOutput(terminal.rows, wide) !== null) continue;
        const tall = rowsOfPicture(terminal.rows, wide);
        if (tall === null || (tall >= Math.min(...heights) && tall <= Math.max(...heights))) {
          return true;
        }
      }
      return false;
    });
    if (drawn === undefined) problems.push(`${when}: ${problem}`);
    const age = drawn ?? seen.length;
    ages.push(age);
  }
  return { frames: seen.length, problems, ages, last: seen.at(-1)?.terminal ?? null };
}
