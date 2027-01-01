/**
 * Fixed performance budgets (B1–B17) from PLAN.md, median-of-5 + spread aggregation,
 * system telemetry (load average, power source), and result table formatting.
 */
import { loadavg } from "node:os";

export type BudgetId =
  | "B1"
  | "B2"
  | "B3"
  | "B4"
  | "B5"
  | "B6"
  | "B7"
  | "B8"
  | "B9"
  | "B10"
  | "B11"
  | "B12"
  | "B13"
  | "B14"
  | "B15"
  | "B16"
  | "B17";

export interface BudgetSpec {
  id: BudgetId;
  metric: string;
  targetLabel: string;
  condition: string;
  unit: string;
  /** Returns true iff the measured numeric value satisfies the fixed budget. */
  passes: (value: number, extra?: Record<string, number>) => boolean;
}

export const BUDGETS: readonly BudgetSpec[] = [
  {
    id: "B1",
    metric: "Switch to hidden terminal -> first correct frame (p95)",
    targetLabel: "≤ 16 ms",
    condition: "Long-hidden + heavy output, empty & 50k scrollback, 400x100",
    unit: "ms",
    passes: (v) => v <= 16,
  },
  {
    id: "B2",
    metric: "Bytes sent to renderer for long-hidden terminal",
    targetLabel: "0 B",
    condition: "1,000 sessions open, 100 busy",
    unit: "B",
    passes: (v) => v === 0,
  },
  {
    id: "B3",
    metric: "Renderer memory per long-hidden session",
    targetLabel: "≤ 50 KB",
    condition: "1,000 sessions open",
    unit: "KB",
    passes: (v) => v <= 50,
  },
  {
    id: "B4",
    metric: "Main-thread time spent on terminals per frame",
    targetLabel: "≤ 1 ms",
    condition: "64 visible busy TUIs",
    unit: "ms",
    passes: (v) => v <= 1,
  },
  {
    id: "B5",
    metric: "Main-thread tasks > 16 ms caused by terminals",
    targetLabel: "0",
    condition: "open, switch, move, drag, maximize, worktree switch",
    unit: "tasks",
    passes: (v) => v === 0,
  },
  {
    id: "B6",
    metric: "Focused terminal sustained frame rate",
    targetLabel: "≥ 58 fps",
    condition: "64 visible busy TUIs in one window",
    unit: "fps",
    passes: (v) => v >= 58,
  },
  {
    id: "B7",
    metric: "Unfocused visible terminals sustained rate",
    targetLabel: "≥ 15 fps (0 drops)",
    condition: "64 visible busy TUIs in one window",
    unit: "fps",
    passes: (v, extra) => v >= 15 && (extra?.drops ?? 0) === 0,
  },
  {
    id: "B8",
    metric: "Render worker frame time (p95)",
    targetLabel: "≤ 8 ms",
    condition: "64 visible busy TUIs",
    unit: "ms",
    passes: (v) => v <= 8,
  },
  {
    id: "B9",
    metric: "Keypress to glyph on screen beyond PTY RTT (p95)",
    targetLabel: "≤ 16.67 ms (1 frame)",
    condition: "Idle and with 64 visible busy TUIs",
    unit: "ms",
    passes: (v) => v <= 16.67,
  },
  {
    id: "B10",
    metric: "GPU devices/contexts per window; fallbacks",
    targetLabel: "1; 0",
    condition: "Any number of terminals (64 visible)",
    unit: "ctx",
    passes: (v, extra) => v === 1 && (extra?.fallbacks ?? 0) === 0,
  },
  {
    id: "B11",
    metric: "Glyph atlas memory",
    targetLabel: "≤ 64 MB",
    condition: "64 visible, mixed scripts and emoji",
    unit: "MB",
    passes: (v) => v <= 64,
  },
  {
    id: "B12",
    metric: "New terminal: panel created to first frame",
    targetLabel: "≤ 50 ms",
    condition: "10 open",
    unit: "ms",
    passes: (v) => v <= 50,
  },
  {
    id: "B13",
    metric: "Host CPU, parse + diff per 60fps session",
    targetLabel: "≤ 5% core",
    condition: "Recorded sessions",
    unit: "%",
    passes: (v) => v <= 5,
  },
  {
    id: "B14",
    metric: "Data sent to renderer / raw PTY bytes",
    targetLabel: "≤ 1.0x",
    condition: "Each recorded session at 60fps and 15fps",
    unit: "x",
    passes: (v) => v <= 1.0,
  },
  {
    id: "B15",
    metric: "Key/scroll/resize confirmed beyond added latency (p95)",
    targetLabel: "≤ 16.67 ms (+1 frame)",
    condition: "20, 80, 200 ms RTT between host and renderer",
    unit: "ms",
    passes: (v) => v <= 16.67,
  },
  {
    id: "B16",
    metric: "Catch-up after flood/stall (latency+jitter+drops)",
    targetLabel: "≤ 1 RTT; 0 backlog; ≤ 100 ms stall",
    condition: "20, 80, 200 ms RTT, ±50% jitter, dropped connections",
    unit: "ms",
    passes: (v, extra) =>
      v <= 100 && (extra?.backlog ?? 0) === 0 && (extra?.rttSlackMs ?? 0) <= 16.67,
  },
  {
    id: "B17",
    metric: "WebGL2 fallback forced on (B5, B6, B9, B10)",
    targetLabel: "all 4 pass",
    condition: "64 visible busy TUIs, WebGL2 forced",
    unit: "pass",
    passes: (v) => v === 1,
  },
];

export interface MetricSample {
  value: number;
  extra?: Record<string, number>;
  detail?: string;
}

export interface AggregatedMetric {
  id: BudgetId;
  measured: boolean;
  median: number | null;
  min: number | null;
  max: number | null;
  samples: number[];
  extra?: Record<string, number>;
  detail?: string;
  pass: boolean;
}

export interface BenchSystemInfo {
  timestamp: string;
  loadAvg: [number, number, number];
  powerSource: string;
  electronVersion?: string;
  bunVersion: string;
}

export interface ScaleTierMetrics {
  tier: "1/10" | "8/100" | "64/1000";
  mode: "xterm" | "gpu";
  totalCpuPercent: number;
  gpuMemoryMb: number;
  rendererMemoryMb: number;
}

export interface BenchReport {
  mode: "xterm" | "gpu";
  runs: number;
  system: BenchSystemInfo;
  results: Record<BudgetId, AggregatedMetric>;
  scaleTiers?: ScaleTierMetrics[];
  bytesPerSecByTier?: Record<string, number>;
  e1ProfileSplit?: {
    parsePercent: number;
    frameBuildPercent: number;
    otherPercent: number;
    msPerFrame: number;
  };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].toSorted((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx]!;
}

export function aggregateSamples(
  spec: BudgetSpec,
  samples: readonly MetricSample[],
): AggregatedMetric {
  if (samples.length === 0) {
    return {
      id: spec.id,
      measured: false,
      median: null,
      min: null,
      max: null,
      samples: [],
      pass: false,
    };
  }
  const nums = samples.map((s) => s.value);
  const med = round2(median(nums));
  const min = round2(Math.min(...nums));
  const max = round2(Math.max(...nums));
  // Aggregate extras via median per key
  const extraKeys = new Set<string>();
  for (const s of samples) {
    if (s.extra) {
      for (const k of Object.keys(s.extra)) extraKeys.add(k);
    }
  }
  const extra: Record<string, number> = {};
  for (const k of extraKeys) {
    const vals = samples.map((s) => s.extra?.[k]).filter((v): v is number => v !== undefined);
    if (vals.length > 0) extra[k] = round2(median(vals));
  }
  const pass = spec.passes(med, extra);
  return {
    id: spec.id,
    measured: true,
    median: med,
    min,
    max,
    samples: nums.map(round2),
    extra: extraKeys.size > 0 ? extra : undefined,
    detail: samples.at(-1)?.detail,
    pass,
  };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function readSystemInfo(): BenchSystemInfo {
  const [l1, l5, l15] = loadavg();
  let powerSource = "unknown";
  try {
    const proc = Bun.spawnSync(["pmset", "-g", "batt"]);
    const out = proc.stdout.toString("utf8");
    const m = /Now drawing from '([^']+)'/.exec(out);
    if (m?.[1]) powerSource = m[1];
  } catch {
    // ignore
  }
  return {
    timestamp: new Date().toISOString(),
    loadAvg: [round2(l1 ?? 0), round2(l5 ?? 0), round2(l15 ?? 0)],
    powerSource,
    bunVersion: Bun.version,
  };
}

export function formatBudgetTable(report: BenchReport, baseline?: BenchReport | null): string {
  const header = [
    "#   ",
    "Metric".padEnd(50),
    "Target".padEnd(22),
    "Baseline".padEnd(14),
    "Result (spread)".padEnd(26),
    "Status",
  ].join(" | ");
  const sep = "-".repeat(header.length);
  const rows = [
    `Terminal Benchmark Check (${report.mode}, median of ${report.runs} runs)`,
    `Load avg: ${report.system.loadAvg.join(" / ")} | Power: ${report.system.powerSource} | ${report.system.timestamp}`,
    sep,
    header,
    sep,
  ];
  for (const spec of BUDGETS) {
    const res = report.results[spec.id];
    const base = baseline?.results[spec.id];
    const baseStr =
      base && base.measured && base.median !== null ? `${base.median} ${spec.unit}` : "—";
    let resStr = "UNMEASURED";
    if (res && res.measured && res.median !== null) {
      const spread =
        res.min !== null && res.max !== null && res.samples.length > 1
          ? ` (${res.min}–${res.max})`
          : "";
      resStr = `${res.median} ${spec.unit}${spread}`;
    }
    const status = !res || !res.measured ? "FAIL (missing)" : res.pass ? "PASS" : "FAIL";
    rows.push(
      [
        spec.id.padEnd(4),
        spec.metric.slice(0, 50).padEnd(50),
        spec.targetLabel.slice(0, 22).padEnd(22),
        baseStr.slice(0, 14).padEnd(14),
        resStr.slice(0, 26).padEnd(26),
        status,
      ].join(" | "),
    );
  }
  rows.push(sep);
  return rows.join("\n");
}
