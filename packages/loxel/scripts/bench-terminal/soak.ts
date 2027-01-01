/**
 * Runs many busy terminals for a long time while switching between them without a pause, and checks
 * that nothing drifts: every screen it stops to look at is the host's, and memory stays flat once
 * the terminals' histories are full.
 *
 *   bun scripts/bench-terminal/soak.ts [--minutes 30] [--sessions 100]
 */
import { parseArgs } from "node:util";

import type { PageProbe } from "./page-probe";
import { Rig } from "./rig";
import { playAgents } from "./scenarios";
import { expectRight } from "./screen-check";
import { median } from "./statistics";

declare const benchProbe: PageProbe;

const { values } = parseArgs({
  options: {
    minutes: { type: "string", default: "30" },
    sessions: { type: "string", default: "100" },
  },
});
const minutes = Number(values.minutes);
const count = Number(values.sessions);
/** What the last third of the run may hold over the third before it. */
const ALLOWED_GROWTH = 1.05;
const GROUPS = 4;

interface Sample {
  at: number;
  /** In MB: the heaps of the window's page and worker, its process, the GPU's, and the host's. */
  heap: number;
  window: number;
  gpu: number;
  host: number;
}

const rig = await Rig.start({ path: "screens", instance: 3060, scrollbackLines: 1000 });
const samples: Sample[] = [];
let problem: string | null = null;
let [switches, checks] = [0, 0];
try {
  // Four groups side by side, each with its share of the tabs.
  const firsts = await rig.open(GROUPS, { columns: 2 });
  await rig.page.evaluate((keep) => benchProbe.closeAll(keep), firsts);
  const groups = firsts.map((id) => [id]);
  for (const group of groups) {
    await rig.page.evaluate((id) => benchProbe.activate(id), group[0]!);
    group.push(...(await rig.open(count / GROUPS - 1, { focus: false })));
  }
  const ids = groups.flat();
  await playAgents(rig, ids);
  const startedAt = performance.now();
  const minute = () => (performance.now() - startedAt) / 60_000;
  const gpuMemory = () =>
    rig.app.main.evaluate(({ app }) => {
      const gpu = app.getAppMetrics().find(({ type }) => type === "GPU");
      return (gpu?.memory.workingSetSize ?? 0) / 1024;
    });
  const sample = async () => {
    const taken: Sample = {
      at: minute(),
      heap: (await rig.heap()) / 2 ** 20,
      window: (await rig.windowMemory()) / 2 ** 20,
      gpu: await gpuMemory(),
      host: (await rig.host.stats()).rssBytes / 2 ** 20,
    };
    samples.push(taken);
    const { at, heap, window, gpu, host } = taken;
    console.log(
      `${at.toFixed(1)} min: heaps ${heap.toFixed(1)}, window ${window.toFixed(0)}, GPU ${gpu.toFixed(0)}, host ${host.toFixed(0)} MB; ${switches} switches, ${checks} screens checked`,
    );
  };
  const between = (minutes * 60_000) / 30;
  let sampleAt = 0;
  while (minute() < minutes) {
    for (let turn = 0; turn < 20; turn++) {
      const group = groups[Math.floor(Math.random() * GROUPS)]!;
      const id = group[Math.floor(Math.random() * group.length)]!;
      await rig.page.evaluate((terminal) => benchProbe.activate(terminal), id);
      switches++;
      await Bun.sleep(Math.random() * 150);
    }
    const group = groups[Math.floor(Math.random() * GROUPS)]!;
    const id = group[Math.floor(Math.random() * group.length)]!;
    await rig.page.evaluate((terminal) => benchProbe.activate(terminal), id);
    await expectRight(rig, [id], 10_000);
    checks++;
    await playAgents(rig, [id]);
    if (performance.now() - startedAt >= sampleAt) {
      await sample();
      sampleAt += between;
    }
  }
  await sample();
} catch (error) {
  problem = String(error);
} finally {
  await rig.stop();
}

const third = Math.floor(samples.length / 3);
for (const name of ["heap", "window", "gpu", "host"] as const) {
  const of = (part: Sample[]) => median(part.map((taken) => taken[name]));
  const [middle, last] = [of(samples.slice(third, third * 2)), of(samples.slice(third * 2))];
  const isFlat = last <= middle * ALLOWED_GROWTH;
  console.log(
    `${isFlat ? "flat " : "GREW "} ${name}: ${middle.toFixed(1)} MB, then ${last.toFixed(1)} MB`,
  );
  if (!isFlat) problem ??= `The ${name} memory grew`;
}
console.log(problem ? `Fails: ${problem}` : `Passes: ${switches} switches, ${checks} checks.`);
process.exit(problem ? 1 : 0);
