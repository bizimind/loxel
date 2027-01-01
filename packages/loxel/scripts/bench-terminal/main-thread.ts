/**
 * What the window's main thread does while something happens: its tasks, from Chromium's tracing,
 * and how much of each ran terminal code, from the CPU profiler's stacks mapped back to source files.
 */
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

import { LOXEL_ROOT } from "../demo/demo-app";
import type { CdpTarget } from "./cdp";
import { SourceMap } from "./source-map";

/** Source files whose code is the terminals'. */
const TERMINAL_SOURCES =
  /@xterm\/|components\/terminal\/|terminal-renderer\/|terminal-screen\/|api\/terminal-stream/;
const ASSETS = resolve(LOXEL_ROOT, "dist-electron/renderer/assets");
const SAMPLING_US = 200;

export interface MainThreadTask {
  ms: number;
  /** Time in terminal code, and in what it called. */
  terminalMs: number;
}

export interface MainThreadReport {
  /** How long was watched. */
  ms: number;
  tasks: MainThreadTask[];
  busyMs: number;
  terminalMs: number;
  /** Terminal time by source file, the largest first. */
  bySource: [string, number][];
  /** The same by the function that ran, native ones included. */
  byFunction: [string, number][];
}

/** The tasks of over `ms` that would not have been without the terminals' share. */
export function tasksOverFromTerminals(report: MainThreadReport, ms: number): MainThreadTask[] {
  return report.tasks.filter((t) => t.ms > ms && (t.ms - t.terminalMs <= ms || t.terminalMs > ms));
}

interface CallFrame {
  url: string;
  functionName: string;
  lineNumber: number;
  columnNumber: number;
}
interface Profile {
  nodes: { id: number; callFrame: CallFrame; children?: number[] }[];
  startTime: number;
  samples: number[];
  timeDeltas: number[];
}
interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  pid: number;
  tid: number;
  args?: { name?: string };
}

const maps = new Map<string, SourceMap | null>();
function sourceOf({ url, lineNumber, columnNumber }: CallFrame): string | null {
  const name = basename(url.split("?")[0]!);
  if (!name.endsWith(".js")) return null;
  let map = maps.get(name);
  if (map === undefined) {
    const file = resolve(ASSETS, `${name}.map`);
    map = existsSync(file) ? new SourceMap(readFileSync(file, "utf8")) : null;
    maps.set(name, map);
  }
  return map?.sourceAt(lineNumber, columnNumber) ?? null;
}

/** For each profile node, the terminal source nearest the top of its stack, if any. */
function terminalSources(profile: Profile): Map<number, string> {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]));
  const found = new Map<number, string>();
  const root = profile.nodes[0];
  const stack: [number, string | null][] = root ? [[root.id, null]] : [];
  for (let next = stack.pop(); next; next = stack.pop()) {
    const [id, inherited] = next;
    const node = nodes.get(id);
    if (!node) continue;
    const source = sourceOf(node.callFrame);
    const own = source && TERMINAL_SOURCES.test(source) ? source : inherited;
    if (own) found.set(id, own);
    for (const child of node.children ?? []) stack.push([child, own]);
  }
  return found;
}

/**
 * Watch the main thread of `page` while `action` runs. Without `isProfiled` the report only has the
 * tasks and how long they took, which profiling makes longer, up to twice as long.
 */
export async function watchMainThread<T>(
  page: CdpTarget,
  action: () => Promise<T>,
  { isProfiled = true } = {},
): Promise<{ result: T; report: MainThreadReport }> {
  if (!existsSync(ASSETS)) throw new Error("Build the app with source maps first");
  const events: TraceEvent[] = [];
  const { cdp } = page;
  const stopCollecting = cdp.on("Tracing.dataCollected", ({ value }) => {
    for (const event of value as TraceEvent[]) events.push(event);
  });
  const pid = await rendererPid(page);
  await cdp.send("Tracing.start", {
    transferMode: "ReportEvents",
    traceConfig: {
      includedCategories: ["disabled-by-default-devtools.timeline", "__metadata"],
      excludedCategories: ["*"],
    },
  });
  if (isProfiled) {
    await page.send("Profiler.enable");
    await page.send("Profiler.setSamplingInterval", { interval: SAMPLING_US });
    await page.send("Profiler.start");
  }
  const startedAt = performance.now();
  const result = await action();
  const ms = performance.now() - startedAt;
  const { profile } = isProfiled
    ? ((await page.send("Profiler.stop")) as unknown as { profile: Profile })
    : { profile: { nodes: [], startTime: 0, samples: [], timeDeltas: [] } };
  const complete = new Promise<void>((done) => {
    const stop = cdp.on("Tracing.tracingComplete", () => {
      stop();
      done();
    });
  });
  await cdp.send("Tracing.end");
  await complete;
  stopCollecting();
  return { result, report: buildReport(ms, profile, events, pid) };
}

async function rendererPid(page: CdpTarget): Promise<number> {
  const { processInfo } = (await page.cdp.send("SystemInfo.getProcessInfo")) as {
    processInfo: { type: string; id: number }[];
  };
  const renderers = processInfo.filter(({ type }) => type === "renderer");
  const [only] = renderers;
  if (!only || renderers.length !== 1) throw new Error("Expected one renderer process");
  return only.id;
}

function buildReport(
  ms: number,
  profile: Profile,
  events: TraceEvent[],
  pid: number,
): MainThreadReport {
  const main = events.find(
    (e) => e.pid === pid && e.name === "thread_name" && e.args?.name === "CrRendererMain",
  );
  const spans = events
    .filter((e) => e.name === "RunTask" && e.ph === "X" && e.pid === pid && e.tid === main?.tid)
    .map((e) => ({ start: e.ts, end: e.ts + (e.dur ?? 0), terminalUs: 0 }))
    .toSorted((a, b) => a.start - b.start);
  const sources = terminalSources(profile);
  const bySource = new Map<string, number>();
  const byFunction = new Map<string, number>();
  const names = new Map(
    profile.nodes.map(({ id, callFrame }) => [
      id,
      `${callFrame.functionName || "(anonymous)"} ${sourceOf(callFrame)?.split("/").at(-1) ?? ""}`,
    ]),
  );
  let time = profile.startTime;
  let span = 0;
  let terminalUs = 0;
  for (const [index, id] of profile.samples.entries()) {
    // A sample stands for the time until the next one.
    time += profile.timeDeltas[index] ?? 0;
    const lasted = Math.min(profile.timeDeltas[index + 1] ?? 0, 5000);
    const source = sources.get(id);
    if (!source || lasted < 0) continue;
    terminalUs += lasted;
    bySource.set(source, (bySource.get(source) ?? 0) + lasted / 1000);
    const name = names.get(id) ?? "";
    byFunction.set(name, (byFunction.get(name) ?? 0) + lasted / 1000);
    while (span < spans.length - 1 && spans[span]!.end < time) span++;
    const current = spans[span];
    if (current && time >= current.start) current.terminalUs += lasted;
  }
  const tasks = spans.map(({ start, end, terminalUs: own }) => ({
    ms: (end - start) / 1000,
    terminalMs: own / 1000,
  }));
  return {
    ms,
    tasks,
    busyMs: tasks.reduce((sum, task) => sum + task.ms, 0),
    terminalMs: terminalUs / 1000,
    bySource: [...bySource].toSorted((a, b) => b[1] - a[1]),
    byFunction: [...byFunction].toSorted((a, b) => b[1] - a[1]).slice(0, 20),
  };
}
