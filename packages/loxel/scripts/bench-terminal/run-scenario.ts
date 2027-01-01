/**
 * Runs one scenario of the terminal benchmark once and writes its values, by budget row:
 *
 *   bun scripts/bench-terminal/run-scenario.ts <scenario> <xterm|screens> <result.json> [instance]
 *
 * check.ts runs every scenario this way, each in a process of its own under the machine's lock.
 */
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";

import { $ } from "bun";
import { z } from "zod";

import { FRAME_MS } from "./budgets";
import { hostCosts } from "./host-costs";
import { type MainThreadReport, tasksOverFromTerminals } from "./main-thread";
import type { PageProbe } from "./page-probe";
import { Rig, type RigOptions, type TerminalPath } from "./rig";
import {
  keyLatencies,
  manyTabs,
  manyWorktrees,
  openGrid,
  openLatencies,
  playAgents,
  remoteInput,
  remoteRecovery,
  runGrid,
  stuck,
  switchesOnScreen,
  switchLatencies,
  transitions,
} from "./scenarios";
import { CHANCE, median, percentile, ratesPerSecond, standardErrorsOver } from "./statistics";

declare const benchProbe: PageProbe;

export const ScenarioResultSchema = z.object({
  scenario: z.string(),
  path: z.enum(["xterm", "screens"]),
  /** Values by budget row. */
  rows: z.record(z.string(), z.number()),
  /** What a pooled row counted, and how many to expect without terminals. */
  counts: z.record(z.string(), z.tuple([z.number(), z.number()])).optional(),
  /** Whatever else helps to read them. */
  detail: z.record(z.string(), z.unknown()),
  load: z.number(),
  power: z.string(),
});
export type ScenarioResult = z.infer<typeof ScenarioResultSchema>;

type Values = Pick<ScenarioResult, "rows" | "detail" | "counts">;
type Scenario = (
  start: (options?: Partial<RigOptions>) => Promise<Rig>,
  path: TerminalPath,
  instance: number,
) => Promise<Values>;

/** At Loxel's default font: 400 columns by 100 rows fill it. */
const BIG_WINDOW = { width: 3340, height: 1960 };
/** A 6K display at 1x: each cell of an 8 by 8 grid holds about 88 columns by 17 rows. */
const GRID_WINDOW = { window: { width: 3008, height: 1692 }, zoom: 0.5 };
/** The longest a scenario may take, and hold up every other timed run on the machine. */
const MAX_MINUTES = 12;
/** How long until a hidden terminal counts as long hidden, on either renderer. */
const LONG_HIDDEN_MS = 10_000;

/** What the machine runs on. On battery it is slower, and may sleep. */
export async function powerSource(): Promise<"AC" | "battery"> {
  if (process.platform !== "darwin") return "AC";
  return (await $`pmset -g batt`.quiet().text()).includes("AC Power") ? "AC" : "battery";
}

const overBudget = (report: MainThreadReport) => tasksOverFromTerminals(report, FRAME_MS);
const summary = (samples: readonly number[]) => ({
  p50: percentile(samples, 50),
  p95: percentile(samples, 95),
  max: Math.max(...samples),
  samples: samples.length,
});
const p95 = (samples: readonly number[]) => percentile(samples, 95);

async function withRig(rig: Rig, run: (rig: Rig) => Promise<Values>): Promise<Values> {
  try {
    await Bun.sleep(1500);
    return await run(rig);
  } finally {
    await rig.stop();
  }
}

const switching: Scenario = async (start, path): Promise<Values> => {
  const detail: Record<string, unknown> = {};
  let worst = 0;
  await withRig(await start({ window: BIG_WINDOW }), async (rig) => {
    const cases = {
      "empty, just hidden": [0, 2000, false, false],
      "empty, long hidden": [0, LONG_HIDDEN_MS, true, false],
      "50,000 lines, just hidden": [50_000, 2000, false, false],
      "50,000 lines, long hidden": [50_000, LONG_HIDDEN_MS, true, false],
      "empty, long hidden, by keyboard": [0, LONG_HIDDEN_MS, true, true],
    } as const;
    for (const [name, [scrollbackLines, hiddenMs, busyWhileHidden, isByKey]] of Object.entries(
      cases,
    )) {
      const latencies = await switchLatencies(
        rig,
        { scrollbackLines, hiddenMs, busyWhileHidden, isByKey },
        20,
      );
      detail[name] = summary(latencies);
      worst = Math.max(worst, p95(latencies));
      const [rest = ""] = await rig.terminalIds();
      await rig.page.evaluate((keep) => benchProbe.closeAll(keep), [rest]);
    }
    detail.size = Object.values((await rig.host.stats()).sessions)[0];
    return { rows: {}, detail: {} };
  });
  // The frames are read in the worker's own terms, which xterm.js's has none of.
  if (path === "xterm") return { rows: { B1: worst }, detail };
  let lateFrames = 0;
  for (const isByKey of [false, true]) {
    await withRig(await start({ window: { width: 1400, height: 900 } }), async (rig) => {
      const seen = await switchesOnScreen(rig, { hiddenMs: LONG_HIDDEN_MS, rounds: 2, isByKey });
      lateFrames += seen.lateFrames.reduce((sum, frames) => sum + frames, 0);
      detail[isByKey ? "key to pixels" : "press to pixels"] = {
        ...summary(seen.latencies),
        lateFrames: seen.lateFrames,
      };
      return { rows: {}, detail: {} };
    });
  }
  return { rows: { B1: worst, "B1-blank": lateFrames }, detail };
};

async function smallValues(rig: Rig): Promise<Values> {
  await rig.open(9);
  await Bun.sleep(1000);
  const opened = await openLatencies(rig, 20);
  const [id = ""] = await rig.open(1);
  await Bun.sleep(500);
  const keys = await keyLatencies(rig, id, 40);
  return {
    rows: { B12: p95(opened), "B9-idle": p95(keys) },
    detail: { open: summary(opened), key: summary(keys) },
  };
}
const small: Scenario = async (start) => withRig(await start(), smallValues);

/** The share of the frames due by each unfocused terminal's schedule that it drew, at worst. */
function scheduleHeld(draws: Record<string, number[]>, focused: string, ms: number): number {
  const rates = Object.entries(draws)
    .filter(([id]) => id !== focused)
    .map(([, times]) => times.length / (ms / 1000));
  return Math.min(100, (Math.min(...rates) / 15) * 100);
}

async function gridValues(rig: Rig): Promise<Values> {
  const ids = await openGrid(rig, 8, 8);
  const { sessions } = await rig.host.stats();
  const shown = Object.entries(sessions).filter(([id]) => ids.includes(id));
  const grid = await runGrid(rig, ids, 10_000);
  const { report, draws, focused, ms, startedAt, renderer } = grid;
  const focusedRates = ratesPerSecond(draws[focused] ?? [], startedAt, ms);
  const keys = await keyLatencies(rig, focused, 40).catch((error: unknown) => [stuck(error)]);
  // Every script at once, for the glyph atlas.
  for (const [index, id] of ids.entries()) {
    const recording = ["unicode", "bidi", "art", "truecolor"][index % 4]!;
    await rig.host.play([id], { recording, speed: 1, loop: true });
  }
  await Bun.sleep(4000);
  const mixed = await rig.rendererStats();
  const contexts = await rig.page.evaluate(() => benchProbe.contexts());
  const domRenderers = await rig.page.evaluate(() => benchProbe.domRendererCount());
  return {
    rows: {
      // The page's own frame clock stops when it is overloaded, so frames are counted at 60 a second.
      // The more of two: the terminals' own code, and everything the main thread does beyond what it
      // does without their output, such as laying out and putting together the page.
      B4: Math.max(
        report.terminalMs / (ms / FRAME_MS),
        report.busyMs / (ms / FRAME_MS) - grid.idleBusyPerFrame,
      ),
      B5: overBudget(report).length,
      B6: Math.min(...focusedRates),
      B7: scheduleHeld(draws, focused, ms),
      "B9-busy": p95(keys),
      "B10-gpu": mixed ? mixed.created : contexts.created - contexts.lost,
      "B10-fallbacks": domRenderers + (mixed?.lost ?? 0),
      ...(renderer ? { B8: p95(renderer.frameMs) } : {}),
      ...(mixed ? { B11: mixed.atlasBytes / 2 ** 20 } : {}),
    },
    detail: {
      backend: mixed?.backend,
      worker: renderer && summary(renderer.frameMs),
      glyphs: mixed?.glyphs,
      focusedRates,
      unfocusedRates: summary(
        Object.entries(draws)
          .filter(([id]) => id !== focused)
          .map(([, times]) => times.length / (ms / 1000)),
      ),
      leastUnfocused: Math.min(
        ...Object.entries(draws)
          .filter(([id]) => id !== focused)
          .map(([, times]) => times.length / (ms / 1000)),
      ),
      pageFps: grid.frames / (ms / 1000),
      mainThreadBusyPerFrame: report.busyMs / (ms / FRAME_MS),
      mainThreadIdlePerFrame: grid.idleBusyPerFrame,
      terminalCodePerFrame: report.terminalMs / (ms / FRAME_MS),
      longestTask: Math.max(...report.tasks.map((task) => task.ms)),
      bySource: report.bySource.slice(0, 5),
      hostCpuPercent: (grid.hostCpuMs / ms) * 100,
      key: summary(keys),
      contexts,
      size: shown[0]?.[1],
    },
  };
}

const grid: Scenario = async (start) => withRig(await start(GRID_WINDOW), gridValues);

/** The renderer without WebGPU: the rows its fallback has to hold too. */
const NO_WEBGPU = ["--disable-features=WebGPUService,WebGPU", "--disable-webgpu"];
const fallback: Scenario = async (start, path): Promise<Values> => {
  if (path === "xterm") return { rows: {}, detail: {} };
  const { rows, detail } = await withRig(
    await start({ ...GRID_WINDOW, switches: NO_WEBGPU }),
    gridValues,
  );
  if (detail.backend !== "webgl2") throw new Error(`The fallback ran on ${String(detail.backend)}`);
  const changes = await transitionValues(() => start({ switches: NO_WEBGPU }));
  const idle = await withRig(await start({ switches: NO_WEBGPU }), smallValues);
  return {
    rows: {
      "B17-B5": rows.B5! + changes.rows.B5!,
      "B17-B6": rows.B6!,
      "B17-B9": Math.max(rows["B9-busy"]!, idle.rows["B9-idle"]!),
      "B17-B10-gpu": rows["B10-gpu"]!,
      "B17-B10-fallbacks": rows["B10-fallbacks"]!,
    },
    counts: { "B17-B5-page": changes.counts!["B5-page"]! },
    detail: { ...detail, rows, changes: changes.detail, idle: idle.detail },
  };
};

/**
 * The tasks that terminals made too long in each kind of layout change, counted two ways, of which
 * the worse stands: by the time their code took, which leaves out what the browser does for them, and
 * by how many more there are than in the same changes of panels with nothing in them. Empty panels
 * have such tasks too, a third more or fewer from one run to the next, so only a difference beyond
 * chance counts in one run. All runs together (`counts`) then show a smaller one.
 */
async function transitionValues(start: () => Promise<Rig>): Promise<Values> {
  const run = async (options: Parameters<typeof transitions>[1]) => {
    let reports: Awaited<ReturnType<typeof transitions>> = {};
    await withRig(await start(), async (rig) => {
      reports = await transitions(rig, options);
      return { rows: {}, detail: {} };
    });
    return reports;
  };
  const profiled = await run({});
  const filled = await run({ isProfiled: false });
  const empty = await run({ isProfiled: false, isEmpty: true });
  const long = (report: MainThreadReport | undefined) =>
    (report?.tasks ?? [])
      .map(({ ms }) => ms)
      .filter((ms) => ms > FRAME_MS)
      .toSorted((a, b) => b - a);
  const count = (reports: typeof filled) =>
    Object.values(reports).reduce((sum, report) => sum + long(report).length, 0);
  const attributed = Object.values(profiled).reduce(
    (n, report) => n + overBudget(report).length,
    0,
  );
  const isBeyondChance = standardErrorsOver(count(filled), count(empty)) > CHANCE;
  const excess = isBeyondChance ? count(filled) - count(empty) : 0;
  return {
    rows: { B5: Math.max(attributed, excess) },
    counts: { "B5-page": [count(filled), count(empty)] },
    detail: {
      attributed,
      long: count(filled),
      longWithEmptyPanels: count(empty),
      ...Object.fromEntries(
        Object.entries(filled).map(([name, report]) => [
          name,
          {
            long: long(report),
            longWithEmptyPanels: long(empty[name]),
            attributed: profiled[name] && overBudget(profiled[name]),
            terminalMs: profiled[name]?.terminalMs,
            busyMs: report.busyMs,
            busyMsWithEmptyPanels: empty[name]?.busyMs,
          },
        ]),
      ),
    },
  };
}
const layoutChanges: Scenario = (start) => transitionValues(() => start());

const host: Scenario = async (_start, path): Promise<Values> => {
  if (path === "xterm") return { rows: {}, detail: {} };
  const { bytes, cpu, redraw } = hostCosts();
  return {
    rows: {
      B13: Math.max(...cpu.map(({ cpuPercent }) => cpuPercent)),
      B14: Math.max(...bytes.map(({ byteRatio }) => byteRatio)),
    },
    detail: { bytes, cpu, redraw },
  };
};

const many: Scenario = async (start, path) => {
  // Today's renderer keeps a full terminal for each hidden tab, and a thousand do not fit.
  const isXterm = path === "xterm";
  let tabs: Awaited<ReturnType<typeof manyTabs>> | undefined;
  await withRig(await start(), async (rig) => {
    const count = isXterm ? 200 : 1000;
    tabs = await manyTabs(rig, { count, busy: 100, settleMs: LONG_HIDDEN_MS + 5000 });
    return { rows: {}, detail: {} };
  });
  let spread: Awaited<ReturnType<typeof manyWorktrees>> | undefined;
  await withRig(await start(), async (rig) => {
    spread = await manyWorktrees(rig, { worktrees: isXterm ? 4 : 20, tabs: 50, busy: 100 });
    return { rows: {}, detail: {} };
  });
  if (!tabs || !spread) throw new Error("Unreachable");
  return {
    rows: {
      B2: tabs.hiddenBytes,
      // The heaps' growth for each of a thousand sessions in twenty worktrees, whatever it is for.
      // In one group a thousand tabs cost more each, nearly all of it the tab's own: see `tabs`.
      B3: spread.heapPerSession / 1024,
    },
    detail: { tabs, spread },
  };
};

const remote: Scenario = async (start) =>
  withRig(await start({ remote: true }), async (rig) => {
    const rows: Record<string, number> = {};
    const detail: Record<string, unknown> = {};
    for (const rtt of [20, 80, 200]) {
      const input = await remoteInput(rig, rtt, 20);
      const recovery = await remoteRecovery(rig, rtt, 4);
      rows[`B15-key-${rtt}`] = p95(input.key) - rtt;
      rows[`B15-scroll-${rtt}`] = p95(input.scroll) - rtt;
      rows[`B15-resize-${rtt}`] = p95(input.resize) - rtt;
      rows[`B16-flood-${rtt}`] = Math.max(...recovery.flood) / rtt;
      // Half the round trip, strayed by half each way: that much a frame can fall behind the last.
      rows[`B16-stall-${rtt}`] = Math.max(...recovery.stall) - rtt / 2;
      rows[`B16-reconnect-${rtt}`] = Math.max(...recovery.reconnect);
      detail[rtt] = {
        key: summary(input.key),
        scroll: summary(input.scroll),
        resize: summary(input.resize),
        ...recovery,
      };
    }
    return { rows, detail };
  });

const OutcomesSchema = z.array(
  z.object({
    label: z.string(),
    wrong: z.number(),
    behind: z.number(),
    lastSizeMs: z.number(),
    passes: z.boolean(),
  }),
);

/** Every way to resize a terminal, in every frame presented: resizes.ts, which also runs alone. */
const resizes: Scenario = async (_start, path, instance): Promise<Values> => {
  if (path === "xterm") return { rows: {}, detail: {} };
  const file = join(tmpdir(), `loxel-resizes-${crypto.randomUUID()}.json`);
  const script = join(import.meta.dirname, "resizes.ts");
  // It fails where a resize is wrong, which is for the rows to say.
  await $`${process.execPath} ${script} --json ${file} --instance ${instance}`.quiet().nothrow();
  const outcomes = OutcomesSchema.parse(JSON.parse(await Bun.file(file).text()));
  await Bun.file(file).delete();
  const worst = (of: "behind" | "lastSizeMs") => Math.max(...outcomes.map((one) => one[of]));
  return {
    rows: {
      "R1-wrong": outcomes.reduce((sum, { wrong }) => sum + wrong, 0),
      "R1-behind": worst("behind"),
      "R1-last-size": worst("lastSizeMs"),
    },
    detail: {
      resizes: outcomes.length,
      lastSize: summary(outcomes.map(({ lastSizeMs }) => lastSizeMs).filter((ms) => ms !== 0)),
      failed: outcomes.filter(({ passes }) => !passes),
    },
  };
};

/** Costs at the three scales the design names, which have no budget, and what each terminal is sent. */
const tiers: Scenario = async (start, path) => {
  const detail: Record<string, unknown> = {};
  for (const [columns, rows, open] of [
    [1, 1, 10],
    [4, 2, 100],
    // Today's renderer does not get through a thousand terminals.
    [8, 8, path === "xterm" ? 200 : 1000],
  ] as const) {
    await withRig(await start(columns === 8 ? GRID_WINDOW : {}), async (rig) => {
      const visible = await openGrid(rig, columns, rows);
      const hidden: string[] = [];
      while (visible.length + hidden.length < open) {
        const left = open - visible.length - hidden.length;
        hidden.push(...(await rig.open(Math.min(50, left), { focus: false })));
      }
      const [focused = ""] = visible;
      await playAgents(rig, [...visible, ...hidden.slice(0, 100)]);
      await rig.focus(focused);
      await Bun.sleep(LONG_HIDDEN_MS + 2000);
      const costs = await rig.costs(5000);
      const bytesPerSecond: Record<string, number> = {};
      for (const [tier, ids] of Object.entries({
        focused: [focused],
        visible: visible.slice(1),
        hidden: hidden.slice(0, 100),
      })) {
        if (ids.length === 0) continue;
        const bytes = await rig.terminalBytes(new Set(ids), () => Bun.sleep(5000));
        bytesPerSecond[`each ${tier} terminal`] = bytes / 5 / ids.length;
      }
      detail[`${visible.length} visible, ${open} open`] = { costs, bytesPerSecond };
      return { rows: {}, detail: {} };
    });
  }
  return { rows: {}, detail };
};

export const SCENARIOS = {
  switch: switching,
  small,
  grid,
  transitions: layoutChanges,
  many,
  host,
  fallback,
  remote,
  resizes,
  tiers,
} satisfies Record<string, Scenario>;
export type ScenarioName = keyof typeof SCENARIOS;

if (import.meta.main) {
  const [name = "", path, file, instance = "3000"] = process.argv.slice(2);
  if (!(name in SCENARIOS) || (path !== "xterm" && path !== "screens") || !file) {
    throw new Error("Usage: run-scenario.ts <scenario> <xterm|screens> <result.json> [instance]");
  }
  const rigs: Rig[] = [];
  const start = async (options: Partial<RigOptions> = {}) => {
    const rig = await Rig.start({ path, instance: Number(instance), ...options });
    rigs.push(rig);
    return rig;
  };
  // Idle sleep would stop the clocks and the app in the middle of it.
  const awake =
    process.platform === "darwin"
      ? Bun.spawn(["caffeinate", "-i", "-w", String(process.pid)], {
          stdio: ["ignore", "ignore", "ignore"],
        })
      : null;
  const late = setTimeout(() => {
    console.error(`${name} did not finish in ${MAX_MINUTES} minutes`);
    // Whatever else waits for the machine has waited long enough.
    void Promise.race([rigs.at(-1)?.stop(), Bun.sleep(20_000)]).finally(() => process.exit(1));
  }, MAX_MINUTES * 60_000);
  const load = median(loadavg().slice(0, 1));
  const { rows, counts, detail } = await SCENARIOS[name as ScenarioName](
    start,
    path,
    Number(instance),
  );
  clearTimeout(late);
  awake?.kill();
  const result: ScenarioResult = {
    scenario: name,
    path,
    rows,
    counts,
    detail,
    load,
    power: await powerSource(),
  };
  await Bun.write(file, JSON.stringify(result, null, 2));
}
