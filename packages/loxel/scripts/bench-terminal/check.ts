/**
 * Checks the terminal budgets: `pnpm run bench:terminal:check`. Builds the app, runs every scenario
 * five times in hidden demo apps, prints each row's target, baseline and results, and exits with 1
 * if a row misses its budget in any run or was not measured. See docs/TERMINAL_BENCHMARK.md.
 *
 *   --path xterm      measure today's xterm.js renderer instead (its results are the baseline)
 *   --runs <n>        runs of each scenario
 *   --only <a,b>      only these scenarios; the other rows then count as not measured
 *   --now             do not wait for power and calm: the results only say that it works
 *   --no-build        use the app as built, which must have source maps
 *   --save-baseline   keep the results as the baseline
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, homedir, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { $ } from "bun";

import { LOXEL_ROOT } from "../demo/demo-app";
import { BUDGETS } from "./budgets";
import { type ScenarioResult, powerSource, ScenarioResultSchema, SCENARIOS } from "./run-scenario";
import { median, standardErrorsOver } from "./statistics";

const { values } = parseArgs({
  options: {
    path: { type: "string", default: "screens" },
    runs: { type: "string", default: "5" },
    only: { type: "string" },
    now: { type: "boolean", default: false },
    "no-build": { type: "boolean", default: false },
    "save-baseline": { type: "boolean", default: false },
  },
});

const BASELINE_FILE = join(import.meta.dirname, "baseline.json");
/** Held while a scenario is timed: other heavy work on the machine takes the same lock. */
const LOCK_FILE = join(homedir(), ".cache/loxel-bench.lock");
const runs = Number(values.runs);
const names = values.only?.split(",") ?? Object.keys(SCENARIOS);

if (!values["no-build"]) {
  console.log("Building the app...");
  await $`pnpm exec vite build --sourcemap hidden`
    .cwd(LOXEL_ROOT)
    .env({ ...process.env, ELECTRON: "1" })
    .quiet();
}

const resultsDir = mkdtempSync(join(tmpdir(), "loxel-bench-results-"));
const results: ScenarioResult[] = [];
for (let run = 1; run <= runs; run++) {
  for (const name of names) {
    const file = join(resultsDir, `${name}-${run}.json`);
    if (!values.now) await waitForCalm();
    const child = Bun.spawn(
      [
        "lockf",
        "-k",
        LOCK_FILE,
        process.execPath,
        join(import.meta.dirname, "run-scenario.ts"),
        name,
        values.path,
        file,
      ],
      { cwd: LOXEL_ROOT, stdin: "ignore", stdout: "inherit", stderr: "inherit" },
    );
    const code = await child.exited;
    if (code !== 0 || !existsSync(file)) {
      console.error(`Run ${run} of ${name} failed`);
      continue;
    }
    const result = ScenarioResultSchema.parse(JSON.parse(readFileSync(file, "utf8")));
    results.push(result);
    const rows = Object.entries(result.rows).map(([id, value]) => `${id} ${format(value)}`);
    console.log(
      `Run ${run} of ${name} (load ${result.load.toFixed(1)}, ${result.power}): ${rows.join(", ")}`,
    );
    console.log(`  ${JSON.stringify(result.detail)}`);
  }
}
rmSync(resultsDir, { recursive: true, force: true });

/** Wait, before taking the lock, until the machine is plugged in and not busy with other work. */
async function waitForCalm(): Promise<void> {
  let said = "";
  for (;;) {
    const isBusy = loadavg()[0]! > availableParallelism();
    const reason = (await powerSource()) === "battery" ? "on battery" : isBusy ? "busy" : null;
    if (!reason) return;
    if (reason !== said) console.log(`Waiting: the machine is ${reason} (--now runs anyway)`);
    said = reason;
    await Bun.sleep(30_000);
  }
}

function format(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Math.abs(value) >= 100 ? value.toFixed(0) : String(Number(value.toFixed(2)));
}

/** A row's value in each run: the sum of what the run's scenarios found, for a row of several. */
function valuesOf(id: string): number[] {
  const measured = results.filter((result) => id in result.rows);
  const scenarios = [...new Set(measured.map(({ scenario }) => scenario))];
  const byScenario = scenarios.map((scenario) =>
    measured.filter((result) => result.scenario === scenario).map(({ rows }) => rows[id]!),
  );
  const count = Math.min(...byScenario.map((all) => all.length), scenarios.length ? Infinity : 0);
  return Array.from({ length: count }, (_, run) =>
    byScenario.reduce((sum, all) => sum + all[run]!, 0),
  );
}

const baseline: Record<string, number> = existsSync(BASELINE_FILE)
  ? JSON.parse(readFileSync(BASELINE_FILE, "utf8"))
  : {};
const table = BUDGETS.map((budget) => {
  const counts = results.flatMap((result) => {
    const counted = result.counts?.[budget.id];
    return counted ? [counted] : [];
  });
  const measured = budget.isPooled ? [] : valuesOf(budget.id);
  const all = budget.isPooled ? counts.length : measured.length;
  const complete = all === runs;
  const sum = (side: 0 | 1) => counts.reduce((total, counted) => total + counted[side], 0);
  const value = budget.isPooled ? standardErrorsOver(sum(0), sum(1)) : median(measured);
  // One run that misses is a miss that users meet too.
  const missed = measured.filter((result) => !budget.passes(result)).length;
  const verdict = !complete || !budget.passes(value) ? "FAIL" : missed > 0 ? "unstable" : "pass";
  return {
    budget,
    value,
    verdict,
    cells: [
      budget.id,
      budget.metric,
      `${budget.target} ${budget.unit}`.trim(),
      budget.id in baseline ? format(baseline[budget.id]!) : "not applicable",
      complete ? format(value) : `not measured (${all} of ${runs} runs)`,
      budget.isPooled
        ? counts.map(([counted, expected]) => `${counted}:${expected}`).join(" ")
        : measured.map(format).join(" "),
      verdict,
    ],
  };
});
const header = ["#", "Metric", "Target", "Today", "Median", "Every run", ""];
const widths = header.map((name, column) =>
  Math.max(name.length, ...table.map(({ cells }) => cells[column]!.length)),
);
const line = (cells: readonly string[]) =>
  cells.map((cell, column) => cell.padEnd(widths[column]!)).join("  ");
console.log(`\n${line(header)}`);
for (const { cells } of table) console.log(line(cells));

if (values["save-baseline"]) {
  const saved = table.filter(({ value }) => Number.isFinite(value));
  writeFileSync(
    BASELINE_FILE,
    `${JSON.stringify(Object.fromEntries(saved.map(({ budget, value }) => [budget.id, value])), null, 2)}\n`,
  );
}
const counted = (wanted: string) => table.filter(({ verdict }) => verdict === wanted).length;
const [failed, unstable] = [counted("FAIL"), counted("unstable")];
console.log(
  failed + unstable === 0
    ? "\nEvery budget holds in every run."
    : `\nOf ${table.length} rows, ${failed} fail and ${unstable} miss their target in some run.`,
);
process.exit(failed + unstable === 0 ? 0 : 1);
