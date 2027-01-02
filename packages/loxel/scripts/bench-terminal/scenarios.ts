/**
 * The benchmark's scenarios. Each drives a rig and returns samples; budgets.ts turns them into the
 * rows of the budget table. They run the same on both renderers.
 */
import { FRAME_MS } from "./budgets";
import type { SeenFrame } from "./frame-reader";
import { FrameRecorder, PATTERN_COLORS } from "./frames";
import { type MainThreadReport, watchMainThread } from "./main-thread";
import type { PageProbe } from "./page-probe";
import { PanelUser } from "./panel-user";
import { lineOfCells, patternLine } from "./pattern";
import { clockNow, type Rig } from "./rig";
import { styledRow, seededRandom } from "./synthetic";
import type { WorkerProbe } from "./worker-probe";

declare const benchProbe: PageProbe & Pick<WorkerProbe, "cellSize">;

/** Recorded agents, small enough for a cell of the 64-terminal grid. */
const AGENTS = ["claude-90x21", "codex-90x21", "codex-120x40", "claude-120x40"];
/** A recording as a terminal that never idles: sped up, with its pauses cut to two frames. */
const BUSY = { speed: 4, loop: true, maxGapMs: 33 };

/** Requests to the host at once: a socket queues 128 connections at most on macOS. */
const AT_ONCE = 50;

export async function playAgents(rig: Rig, ids: readonly string[]): Promise<void> {
  for (let from = 0; from < ids.length; from += AT_ONCE) {
    await Promise.all(
      ids.slice(from, from + AT_ONCE).map((id, offset) => {
        const index = from + offset;
        return rig.host.play([id], {
          ...BUSY,
          recording: AGENTS[index % AGENTS.length]!,
          startAt: (index * 0.37) % 1,
        });
      }),
    );
  }
}

let marks = 0;
const nextMark = () => `MARK-${++marks}-END`;

/** A screen full of styled text with `mark` on its last line. */
function markedScreen(cols: number, rows: number, mark: string): string {
  const random = seededRandom(marks);
  const lines = Array.from({ length: rows - 1 }, () => `${styledRow(cols, random)}\x1b[K`);
  return `\x1b[!p\x1b[?1049l\x1b[?2026l\x1b[H${lines.join("\r\n")}\r\n${mark}\x1b[K`;
}

export interface SwitchCase {
  scrollbackLines: number;
  /** How long the terminal has been hidden before each switch. */
  hiddenMs: number;
  /** Whether it printed heavily while hidden. */
  busyWhileHidden: boolean;
  /** With the key for the next tab, which gives no warning, instead of a click on its own. */
  isByKey?: boolean;
}

/**
 * Hidden terminals brought to the front: from when dockview starts to, a frame after the press of the
 * tab or the key, to the terminal's first correct frame, in milliseconds.
 */
export async function switchLatencies(
  rig: Rig,
  { scrollbackLines, hiddenMs, busyWhileHidden, isByKey = false }: SwitchCase,
  samples: number,
): Promise<number[]> {
  const [rest = "", ...ids] = [...(await rig.terminalIds()).slice(0, 1), ...(await rig.open(4))];
  const user = new PanelUser(rig);
  const show = (id: string) => user.clickTab(id);
  // Each is shown once, so it has its size.
  for (const id of ids) {
    await show(id);
    await Bun.sleep(300);
  }
  await show(rest);
  if (scrollbackLines > 0) {
    const random = seededRandom(7);
    const block = `${Array.from({ length: 500 }, () => styledRow(100, random)).join("\r\n")}\r\n`;
    for (let line = 0; line < scrollbackLines; line += 500) await rig.host.emit(ids, block);
    await Bun.sleep(3000);
  }
  const latencies: number[] = [];
  for (let sample = 0; sample < samples; sample += ids.length) {
    if (busyWhileHidden) await playAgents(rig, ids);
    await Bun.sleep(hiddenMs);
    await rig.host.play(ids, null);
    const { sessions } = await rig.host.stats();
    for (const id of ids) {
      const mark = nextMark();
      const { cols, rows } = sessions[id]!;
      await rig.host.emit([id], markedScreen(cols, rows, mark));
      // Past the frame a terminal still streaming would draw it in, and off the frame clock.
      await Bun.sleep(80 + Math.random() * 17);
      await rig.page.evaluate((terminal) => benchProbe.watchActivation(terminal), id);
      const act = () => (isByKey ? user.nextTab() : show(id));
      const { shownAt } = await rig.untilShown(id, mark, act);
      const activatedAt = await rig.page.evaluate(() => benchProbe.activatedAt());
      if (activatedAt === null) throw new Error("The tab was not brought to the front");
      latencies.push(shownAt - activatedAt);
      await Bun.sleep(50);
      // The next tab is one on from the last; otherwise all start from the same one.
      if (!isByKey || id === ids.at(-1)) await show(rest);
      await Bun.sleep(50);
    }
  }
  return latencies;
}

export interface SwitchesOnScreen {
  /** From the press of the tab, or the key, to the first frame presented with the right screen. */
  latencies: number[];
  /** Of each switch, the frames that showed the panel without it. */
  lateFrames: number[];
}

/**
 * Switches between tabs that were hidden for `hiddenMs`, by clicking them or with the keyboard, as
 * the frames that the window presents show them.
 */
export async function switchesOnScreen(
  rig: Rig,
  { hiddenMs, rounds, isByKey }: { hiddenMs: number; rounds: number; isByKey: boolean },
): Promise<SwitchesOnScreen> {
  const user = new PanelUser(rig);
  const ratio = await rig.page.evaluate(() => devicePixelRatio);
  const size = await rig.drawing.waitFor((dpr) => benchProbe.cellSize(dpr), [ratio], {
    what: "the font",
  });
  const cells = [{ width: size.width * ratio, height: size.height * ratio, scrollbar: 14 * ratio }];
  const ids = [...(await rig.terminalIds()).slice(0, 1), ...(await rig.open(5))];
  for (const id of ids) {
    await user.clickTab(id);
    await Bun.sleep(200);
  }
  const { cols, rows } = (await rig.host.stats()).sessions[ids[0]!]!;
  const recorder = await FrameRecorder.start(rig, ids, { isOneGroup: true });
  const offset = await ticksOffset(rig);
  await rig.page.evaluate(() => benchProbe.watchInput());
  const result: SwitchesOnScreen = { latencies: [], lateFrames: [] };
  for (let round = 0; round < rounds; round++) {
    // The last tab is on screen: a step on from it is the first.
    await Bun.sleep(hiddenMs);
    for (const [index, id] of ids.slice(0, -1).entries()) {
      // Every terminal has other lines each time, so none is taken for another or for an older one.
      const first = (round * ids.length + index) * 5;
      const lines = Array.from({ length: rows }, (_, row) =>
        patternLine((first + row) % 256, cols),
      );
      await rig.host.emit([id], `${PATTERN_COLORS}\x1b[2J\x1b[H${lines.join("\r\n")}`);
      await Bun.sleep(150);
      await rig.page.evaluate(() => void benchProbe.takeInputs());
      const { frames } = await recorder.record(
        cells,
        () => (isByKey ? user.nextTab() : user.clickTab(id)),
        () => Bun.sleep(150),
      );
      const [input] = await rig.page.evaluate(() => benchProbe.takeInputs());
      if (!input) throw new Error("The switch never reached the page");
      const isRight = ({ terminals }: SeenFrame) =>
        [2, rows - 3].every(
          (row) => lineOfCells(terminals[0]?.rows[row] ?? "") === (first + row) % 256,
        );
      const after = frames.filter(({ ticks }) => ticks + offset > input.at);
      const shown = after.findIndex(isRight);
      if (shown < 0) throw new Error("A terminal did not show its screen");
      result.latencies.push(after[shown]!.ticks + offset - input.at);
      // Before it, frames still show the tab it was switched from, with its own text.
      const isEmpty = ({ terminals }: SeenFrame) =>
        !!terminals[0] && !terminals[0].rows.some((row) => row.includes("1"));
      result.lateFrames.push(after.slice(0, shown).filter(isEmpty).length);
    }
    await user.clickTab(ids.at(-1)!);
  }
  await recorder.stop();
  return result;
}

/** What to add to the time of a recorded frame for the clock of the probes. */
async function ticksOffset({ page }: Rig): Promise<number> {
  await page.send("Performance.enable");
  const now = () => page.evaluate(() => benchProbe.clock());
  let [best, offset] = [Infinity, 0];
  for (let attempt = 0; attempt < 10; attempt++) {
    const before = await now();
    const { metrics } = (await page.send("Performance.getMetrics")) as {
      metrics: { name: string; value: number }[];
    };
    const after = await now();
    const ticks = metrics.find(({ name }) => name === "Timestamp")!.value * 1000;
    if (after - before >= best) continue;
    best = after - before;
    offset = (before + after) / 2 - ticks;
  }
  return offset;
}

/** From what the user does in `act`, as the page hears of it, to the first frame that shows `text`. */
async function sinceInput(
  rig: Rig,
  id: string,
  text: string,
  act: () => Promise<unknown>,
): Promise<number> {
  await rig.page.evaluate(() => void benchProbe.takeInputs());
  const { shownAt } = await rig.untilShown(id, text, act);
  const inputs = await rig.page.evaluate(() => benchProbe.takeInputs());
  // Of a drag, what counts is where it goes.
  const started = inputs.find(({ type }) => type === "pointermove") ?? inputs[0];
  if (!started) throw new Error("What the user did never reached the page");
  return shownAt - started.at;
}

/** A new terminal: the key that opens it to its first frame with the prompt. */
export async function openLatencies(rig: Rig, samples: number): Promise<number[]> {
  const user = new PanelUser(rig);
  const latencies: number[] = [];
  await rig.page.evaluate(() => benchProbe.watchInput());
  for (let sample = 0; sample < samples; sample++) {
    const id = crypto.randomUUID();
    latencies.push(await sinceInput(rig, id, "bench $", () => user.newTerminal(id)));
    await Bun.sleep(300);
    await user.closeTab();
    await Bun.sleep(300);
  }
  return latencies;
}

/** Key presses in terminal `id` to the frame showing their echo, which the program sends at once. */
export async function keyLatencies(rig: Rig, id: string, samples: number): Promise<number[]> {
  await rig.host.play([id], null);
  await rig.host.emit([id], "\x1b[!p\x1b[?1049l\x1b[?2026l\x1b[2J\x1b[H");
  await rig.host.echo([id], true);
  await rig.focus(id);
  await rig.page.evaluate(() => benchProbe.watchInput());
  await Bun.sleep(300);
  const latencies: number[] = [];
  let line = "";
  for (let sample = 0; sample < samples; sample++) {
    if (line.length === 12) {
      line = "";
      await rig.host.emit([id], "\r\x1b[2K");
      await Bun.sleep(60);
    }
    const key = "abcdefghijklmnopqrstuvwxyz"[Math.floor(Math.random() * 26)]!;
    line += key;
    latencies.push(await sinceInput(rig, id, line, () => rig.press(key)));
    await Bun.sleep(40 + Math.random() * 30);
  }
  await rig.host.echo([id], false);
  return latencies;
}

export interface GridResult {
  report: MainThreadReport;
  /** How busy the main thread is for each 60 Hz frame while the same page animates and no terminal prints. */
  idleBusyPerFrame: number;
  /** The page's frame rate meanwhile. */
  frames: number;
  startedAt: number;
  ms: number;
  focused: string;
  draws: Record<string, number[]>;
  hostCpuMs: number;
  renderer: Awaited<ReturnType<Rig["rendererStats"]>>;
}

/** A grid of busy terminals filling the window; the focused one redraws fully at 60 fps. */
export async function openGrid(rig: Rig, columns: number, rows: number): Promise<string[]> {
  const ids = await rig.open(columns * rows, { columns });
  const [first] = await rig.terminalIds();
  await rig.page.evaluate((keep) => benchProbe.closeAll(keep), ids);
  if (!first) throw new Error("The rig has no first terminal");
  await rig.page.evaluate((count) => benchProbe.evenGrid(count), columns);
  await Bun.sleep(3000);
  return ids;
}

export async function runGrid(rig: Rig, ids: readonly string[], ms: number): Promise<GridResult> {
  const [focused = "", ...others] = ids;
  await rig.focus(focused);
  await Bun.sleep(1500);
  const { report: idle } = await watchMainThread(rig.page, () =>
    rig.page.evaluate((duration) => benchProbe.countFrames(duration), 3000),
  );
  await playAgents(rig, others);
  await rig.host.play([focused], { recording: "redraw", speed: 1, loop: true });
  await rig.focus(focused);
  await rig.watchDraws(ids);
  await Bun.sleep(3000);
  const before = await rig.host.stats();
  await rig.takeDraws();
  await rig.rendererStats();
  const startedAt = clockNow();
  const { result: frames, report } = await watchMainThread(rig.page, () =>
    rig.page.evaluate((duration) => benchProbe.countFrames(duration), ms),
  );
  const elapsed = clockNow() - startedAt;
  const draws = await rig.takeDraws();
  const renderer = await rig.rendererStats();
  const after = await rig.host.stats();
  return {
    report,
    idleBusyPerFrame: idle.busyMs / (idle.ms / FRAME_MS),
    frames,
    startedAt,
    ms: elapsed,
    focused,
    draws,
    hostCpuMs: after.cpuMs - before.cpuMs,
    renderer,
  };
}

/**
 * What the main thread does in each kind of layout change, with busy terminals in the panels, or
 * with nothing in them (`isEmpty`). `isProfiled` is as for `watchMainThread`.
 */
export async function transitions(
  rig: Rig,
  { isEmpty = false, isProfiled = true } = {},
): Promise<Record<string, MainThreadReport>> {
  const { page, host } = rig;
  const user = new PanelUser(rig);
  // An empty panel takes no keyboard.
  const pick = (id: string) => (isEmpty ? user.clickTab(id) : user.pick(id));
  const reports: Record<string, MainThreadReport> = {};
  const watch = async (name: string, action: () => Promise<unknown>) => {
    ({ report: reports[name] } = await watchMainThread(
      page,
      async () => {
        await action();
        await Bun.sleep(600);
      },
      { isProfiled },
    ));
  };
  const grid = await rig.open(6, { columns: 3, isEmpty });
  const [first = ""] = await rig.terminalIds();
  await page.evaluate((keep) => benchProbe.closeAll(keep), [first, ...grid]);
  // Tabs behind the grid's last terminal, to switch between.
  const tabs = await rig.open(6, { isEmpty });
  if (!isEmpty) await playAgents(rig, [...grid, ...tabs]);
  await Bun.sleep(4000);

  await watch("open", async () => {
    for (let i = 0; i < 4; i++) {
      if (isEmpty) await rig.open(1, { isEmpty });
      else await user.newTerminal(crypto.randomUUID());
      await Bun.sleep(250);
    }
  });
  await watch("switch", async () => {
    for (let i = 0; i < 18; i++) {
      await user.clickTab(tabs[i % tabs.length]!);
      await Bun.sleep(200);
    }
  });
  await watch("move", async () => {
    // Out of its group and back, which the last tab cannot be.
    for (let i = 0; i < 3; i++) {
      await pick(tabs[i]!);
      await user.split("Down", true);
      await Bun.sleep(300);
      await user.moveTab("Up");
      await Bun.sleep(300);
    }
  });
  await watch("drag", () => user.dragBorder(grid[1]!, 180, 60));
  await watch("maximize", async () => {
    for (let i = 0; i < 4; i++) {
      await pick(grid[i]!);
      await user.toggleMaximized();
      await Bun.sleep(400);
      await user.toggleMaximized();
      await Bun.sleep(400);
    }
  });
  const second = await rig.addWorktree();
  await Bun.sleep(1500);
  if (!isEmpty) await playAgents(rig, Object.keys((await host.stats()).sessions));
  await watch("worktree switch", async () => {
    for (let i = 0; i < 6; i++) {
      const next = i % 2 ? second : rig.worktreePath;
      await user.showWorktree(next);
      await Bun.sleep(800);
      const shown = await page.evaluate(() => benchProbe.shownWorktree());
      if (shown !== next) throw new Error("The worktree stayed");
    }
  });
  return reports;
}

/**
 * Put `rttMs` between the window and its server. The connections are made again over it, as those to
 * a far server are.
 */
export async function setDistance(
  rig: Rig,
  id: string,
  rttMs: number,
  jitter: number,
): Promise<void> {
  const { link, host } = rig;
  if (!link) throw new Error("The rig has no latency proxy");
  link.conditions = { rttMs, jitter };
  link.cut();
  const mark = nextMark();
  await rig.untilShown(id, mark, () => host.emit([id], `\r\n${mark}`), 20_000);
  // The app's own connection comes back after a pause.
  await Bun.sleep(1500 + rttMs * 4);
}

export interface RemoteLatencies {
  key: number[];
  scroll: number[];
  resize: number[];
}

/** Keys, scrolling and resizing with a round trip to the host, each until its frame is confirmed. */
export async function remoteInput(
  rig: Rig,
  rttMs: number,
  samples: number,
): Promise<RemoteLatencies> {
  const { host, page } = rig;
  const [id = "", side = ""] = await rig.open(2, { columns: 2 });
  await Bun.sleep(500);
  await setDistance(rig, id, rttMs, 0);
  const key = await keyLatencies(rig, id, samples);

  const numbered = Array.from({ length: 5000 }, (_, i) => `LINE-${i}-`).join("\r\n");
  await host.emit([id], `\r\n${numbered}`);
  await Bun.sleep(1000 + rttMs * 4);
  const scroll: number[] = [];
  const rows = (await host.stats()).sessions[id]!.rows;
  await page.evaluate(() => benchProbe.watchInput());
  // Up through the history, a third of a screen at a time.
  let top = 5000 - rows;
  for (let sample = 0; sample < samples; sample++) {
    scroll.push(await sinceInput(rig, id, `LINE-${top - 1}-`, () => rig.wheel(id, -300)));
    await Bun.sleep(120);
    top = (await rig.drawing.evaluate((terminal) => benchProbe.topLine(terminal), id)) ?? top;
  }

  await host.resizeReply([id], true);
  const user = new PanelUser(rig);
  const resize: number[] = [];
  for (let sample = 0; sample < samples; sample++) {
    const { resizes } = (await host.stats()).sessions[id]!;
    const drag = () => user.dragBorder(id, sample % 2 ? -160 : 160, 1);
    resize.push(await sinceInput(rig, id, `SIZE ${resizes + 1} END`, drag));
    // Past any second resize, so that none is taken for the next sample's.
    await Bun.sleep(rttMs + 200);
  }
  await setDistance(rig, id, 0, 0);
  await page.evaluate((terminals) => terminals.forEach((t) => benchProbe.close(t)), [id, side]);
  return { key, scroll, resize };
}

export interface RecoveryResult {
  /** From the last byte of a flood leaving the program to the screen showing it. */
  flood: number[];
  /** The longest time between two frames of a steady 60 fps program, over what the link added. */
  stall: number[];
  /** From a cut connection to the newest screen, over what the link held the new one's handshake. */
  reconnect: number[];
}

/** How long a recovery may take before it counts as stuck, which it is then reported as. */
const STUCK_MS = 30_000;
export const stuck = (error: unknown): number => {
  console.warn(String(error));
  return STUCK_MS;
};

/** How fast the newest screen shows after floods, jitter and dropped connections. */
export async function remoteRecovery(
  rig: Rig,
  rttMs: number,
  rounds: number,
): Promise<RecoveryResult> {
  const { host, link } = rig;
  if (!link) throw new Error("The rig has no latency proxy");
  const [id = ""] = await rig.open(1);
  await Bun.sleep(500);
  await setDistance(rig, id, rttMs, 0.5);
  const result: RecoveryResult = { flood: [], stall: [], reconnect: [] };
  await rig.watchDraws([id]);
  for (let round = 0; round < rounds; round++) {
    await host.play([id], { recording: "flood", speed: 1, loop: true });
    await Bun.sleep(1500);
    await host.play([id], null);
    const mark = nextMark();
    result.flood.push(
      await rig
        .untilShown(id, mark, () => host.emit([id], `\r\n${mark}`), STUCK_MS)
        .then(({ result: printedAt, shownAt }) => shownAt - printedAt, stuck),
    );

    await host.play([id], { recording: "redraw", speed: 1, loop: true });
    await Bun.sleep(1000);
    await rig.takeDraws();
    await Bun.sleep(3000);
    const draws = (await rig.takeDraws())[id] ?? [];
    const gaps = draws.slice(1).map((at, index) => at - draws[index]!);
    result.stall.push(Math.max(...gaps));

    const after = nextMark();
    await host.play([id], null);
    const cutAndPrint = async () => {
      link.cut();
      const cutAt = clockNow();
      await host.emit([id], `\x1b[?2026l\r\n${after}`);
      return cutAt;
    };
    result.reconnect.push(
      await rig
        .untilShown(id, after, cutAndPrint, STUCK_MS)
        .then(({ result: cutAt, shownAt }) => shownAt - cutAt - link.screensHandshakeMs, stuck),
    );
  }
  await host.play([id], null);
  await setDistance(rig, id, 0, 0);
  await rig.page.evaluate((terminal) => benchProbe.close(terminal), id);
  return result;
}

export interface ManySessions {
  sessions: number;
  /** Bytes about hidden terminals that reached the window, in `ms`. */
  hiddenBytes: number;
  ms: number;
  /** What the window's heaps grew by for each hidden terminal, and for each tab without one. */
  heapPerTerminal: number;
  heapPerEmptyTab: number;
}

/** Sessions opened as background tabs of one group, some of them busy, once they have settled. */
export async function manyTabs(
  rig: Rig,
  { count, busy, settleMs }: { count: number; busy: number; settleMs: number },
): Promise<ManySessions> {
  const { page } = rig;
  await rig.open(10, { focus: false });
  await Bun.sleep(settleMs);
  const start = await rig.heap();
  const empty = Math.min(count, 300);
  for (let made = 0; made < empty; made += 50) {
    await page.evaluate((tabs) => benchProbe.openEmptyTabs(tabs), 50);
    await Bun.sleep(200);
  }
  await Bun.sleep(2000);
  const withEmpty = await rig.heap();
  const ids: string[] = [];
  while (ids.length < count) {
    ids.push(...(await rig.open(Math.min(50, count - ids.length), { focus: false })));
  }
  await playAgents(rig, ids.slice(0, busy));
  await Bun.sleep(settleMs);
  const withTerminals = await rig.heap();
  const startedAt = performance.now();
  const hiddenBytes = await rig.terminalBytes(new Set(ids), () => Bun.sleep(10_000));
  return {
    sessions: ids.length,
    hiddenBytes,
    ms: performance.now() - startedAt,
    heapPerTerminal: (withTerminals - withEmpty) / ids.length,
    heapPerEmptyTab: (withEmpty - start) / empty,
  };
}

/**
 * What each session adds to the window when a thousand are spread over worktrees, as they are in
 * use: every worktree was visited, and the last one is on screen with its tabs. All that was added
 * counts: tabs, what is on screen, and what the window needs once.
 */
export async function manyWorktrees(
  rig: Rig,
  { worktrees, tabs, busy }: { worktrees: number; tabs: number; busy: number },
): Promise<{ sessions: number; heapPerSession: number; processPerSession: number }> {
  const ids: string[] = [];
  const visit = async (index: number) => {
    const worktreePath = await rig.addWorktree(`wt-${index}`);
    await rig.page.waitFor((path) => benchProbe.shownWorktree() === path, [worktreePath], {
      what: `worktree ${index}`,
    });
    ids.push(...(await rig.open(tabs, { worktreePath })));
    await Bun.sleep(500);
  };
  const settled = async () => {
    await Bun.sleep(12_000);
    return { heap: await rig.heap(), process: await rig.windowMemory() };
  };
  const before = await settled();
  for (let index = 0; index < worktrees; index++) await visit(index);
  await playAgents(rig, ids.slice(0, busy));
  const after = await settled();
  return {
    sessions: ids.length,
    heapPerSession: (after.heap - before.heap) / ids.length,
    processPerSession: (after.process - before.process) / ids.length,
  };
}
