/**
 * Entry point for `pnpm -C packages/loxel run bench:terminal:check`.
 *
 * Runs all scenarios (B1–B17) for `runs` iterations (default 5), computes median + spread,
 * compares against the fixed budget table in `budgets.ts` and the saved baseline, prints the
 * summary table, and exits non-zero on ANY missed budget or unmeasured row.
 *
 * Acquires the machine-wide lock `lockf -k ~/.cache/loxel-bench.lock` automatically unless already
 * held by an outer invocation (never nests).
 */
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { resolve } from "node:path";

import {
  type AggregatedMetric,
  type BenchReport,
  BUDGETS,
  type BudgetId,
  aggregateSamples,
  formatBudgetTable,
  type MetricSample,
  readSystemInfo,
} from "./budgets";
import { runAllScenariosOnce } from "./scenarios";

const RESULTS_DIR = resolve(import.meta.dirname, "results");
const BASELINE_FILE = resolve(RESULTS_DIR, "baseline.json");
const LATEST_FILE = resolve(RESULTS_DIR, "latest.json");
const LOCK_PATH = resolve(homedir(), ".cache/loxel-bench.lock");

function parseArgs(argv: readonly string[]) {
  const flag = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const found = argv.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : undefined;
  };
  const mode = (flag("mode") ?? "gpu") as "gpu" | "xterm";
  const runs = Math.max(1, Number(flag("runs") ?? 5));
  const onlyRaw = flag("only");
  const selected = onlyRaw
    ? new Set(onlyRaw.split(",").map((s) => s.trim().toUpperCase() as BudgetId))
    : null;
  const saveBaseline = argv.includes("--save-baseline");
  const negativeTestDelayMs = argv.includes("--negative-test") ? 200 : undefined;
  const noLock = argv.includes("--no-lock");
  const baseInstance = Number(flag("instance") ?? 3210);
  return { mode, runs, selected, saveBaseline, negativeTestDelayMs, noLock, baseInstance };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  // Acquire the machine-wide lock if not already held (never nest!).
  if (!opts.noLock && process.env.LOXEL_BENCH_LOCK_HELD !== "1") {
    mkdirSync(resolve(homedir(), ".cache"), { recursive: true });
    const proc = Bun.spawn(
      ["lockf", "-k", LOCK_PATH, "bun", import.meta.filename, ...process.argv.slice(2)],
      {
        cwd: process.cwd(),
        env: { ...process.env, LOXEL_BENCH_LOCK_HELD: "1" },
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    const code = await proc.exited;
    process.exit(code);
  }

  const samplesByBudget = new Map<BudgetId, MetricSample[]>();
  for (const spec of BUDGETS) samplesByBudget.set(spec.id, []);

  let lastScaleTiers: BenchReport["scaleTiers"];
  let lastBytesByTier: BenchReport["bytesPerSecByTier"];
  let lastE1: BenchReport["e1ProfileSplit"];

  for (let runIdx = 0; runIdx < opts.runs; runIdx++) {
    const res = await runAllScenariosOnce(
      {
        mode: opts.mode,
        baseInstance: opts.baseInstance + ((runIdx * 4) % 80),
        negativeTestDelayMs: opts.negativeTestDelayMs,
      },
      opts.selected,
    );
    for (const [id, sample] of Object.entries(res.metrics) as [BudgetId, MetricSample][]) {
      samplesByBudget.get(id)?.push(sample);
    }
    if (res.scaleTiers?.length) lastScaleTiers = res.scaleTiers;
    if (res.bytesPerSecByTier) lastBytesByTier = res.bytesPerSecByTier;
    if (res.e1ProfileSplit) lastE1 = res.e1ProfileSplit;
  }

  const aggregated = {} as Record<BudgetId, AggregatedMetric>;
  for (const spec of BUDGETS) {
    aggregated[spec.id] = aggregateSamples(spec, samplesByBudget.get(spec.id) ?? []);
  }

  const report: BenchReport = {
    mode: opts.mode,
    runs: opts.runs,
    system: readSystemInfo(),
    results: aggregated,
    scaleTiers: lastScaleTiers,
    bytesPerSecByTier: lastBytesByTier,
    e1ProfileSplit: lastE1,
  };

  let baseline: BenchReport | null = null;
  if (existsSync(BASELINE_FILE)) {
    try {
      baseline = (await Bun.file(BASELINE_FILE).json()) as BenchReport;
    } catch {
      baseline = null;
    }
  }

  mkdirSync(RESULTS_DIR, { recursive: true });
  await Bun.write(LATEST_FILE, JSON.stringify(report, null, 2) + "\n");
  if (opts.saveBaseline) {
    await Bun.write(BASELINE_FILE, JSON.stringify(report, null, 2) + "\n");
    baseline = report;
  }

  console.log(formatBudgetTable(report, baseline));
  if (report.e1ProfileSplit) {
    console.log(
      `E1 xterm profile split: parse=${report.e1ProfileSplit.parsePercent}% frameBuild=${report.e1ProfileSplit.frameBuildPercent}% other=${report.e1ProfileSplit.otherPercent}% (~${report.e1ProfileSplit.msPerFrame} ms/frame)`,
    );
  }
  if (report.bytesPerSecByTier) {
    console.log("Bytes/sec by subscription tier:", JSON.stringify(report.bytesPerSecByTier));
  }
  if (report.scaleTiers?.length) {
    console.log("Scale tiers:", JSON.stringify(report.scaleTiers));
  }

  // Exit non-zero if ANY budget in the checked set (all 17 by default) failed or was unmeasured!
  const checkedSpecs = opts.selected ? BUDGETS.filter((b) => opts.selected!.has(b.id)) : BUDGETS;
  const failures = checkedSpecs.filter((spec) => {
    const r = report.results[spec.id];
    return !r || !r.measured || !r.pass;
  });

  if (failures.length > 0) {
    console.error(
      `\nFAILED ${failures.length}/${checkedSpecs.length} budgets: ${failures.map((f) => f.id).join(", ")}`,
    );
    process.exit(1);
  }
  console.log(`\nALL ${checkedSpecs.length}/${checkedSpecs.length} BUDGETS PASSED.`);
}

await main();
