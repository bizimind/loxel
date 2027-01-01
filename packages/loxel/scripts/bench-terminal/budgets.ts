/** The budget table: what each row measures, and what passes. */
import { CHANCE } from "./statistics";

export interface Budget {
  id: string;
  metric: string;
  target: string;
  unit: string;
  /** Whether a run's value passes. */
  passes: (value: number) => boolean;
  /** Whether it judges the counts of all runs together (`counts` of a result), not each run. */
  isPooled?: boolean;
}

const atMost = (limit: number) => (value: number) => value <= limit;
const atLeast = (limit: number) => (value: number) => value >= limit;

/** One frame at 60 Hz. */
export const FRAME_MS = 1000 / 60;

const row = (
  id: string,
  metric: string,
  target: string,
  unit: string,
  passes: (value: number) => boolean,
): Budget => ({ id, metric, target, unit, passes });

const pooled = (id: string, metric: string): Budget => ({
  ...row(id, metric, `≤ ${CHANCE}`, "standard errors", atMost(CHANCE)),
  isPooled: true,
});

export const BUDGETS: readonly Budget[] = [
  row("B1", "Switch to a hidden terminal, p95 of the worst case", "≤ 16", "ms", atMost(16)),
  row(
    "B1-blank",
    "Frames with a panel but not its text, 20 long-hidden switches",
    "0",
    "",
    atMost(0),
  ),
  row("B2", "Bytes sent for long-hidden terminals", "0", "B", atMost(0)),
  row("B3", "Renderer memory per long-hidden session", "≤ 50", "KB", atMost(50)),
  row("B4", "Main-thread time on terminals, per frame", "≤ 1", "ms", atMost(1)),
  row("B5", "Main-thread tasks over 16 ms from terminals", "0", "tasks", atMost(0)),
  pooled("B5-page", "Tasks over 16 ms, with terminals and with empty panels, all runs"),
  row("B6", "Focused terminal's frame rate, worst second", "≥ 58", "fps", atLeast(58)),
  row("B7", "Unfocused terminals' frames on schedule, worst terminal", "≥ 99", "%", atLeast(99)),
  row("B8", "Render worker frame time, p95", "≤ 8", "ms", atMost(8)),
  row("B9-idle", "Keypress to glyph, p95, idle", "≤ 16.7", "ms", atMost(FRAME_MS)),
  row("B9-busy", "Keypress to glyph, p95, 64 busy", "≤ 16.7", "ms", atMost(FRAME_MS)),
  row("B10-gpu", "GPU devices or contexts per window", "1", "", (value) => value === 1),
  row("B10-fallbacks", "Renderer fallbacks", "0", "", atMost(0)),
  row("B11", "Glyph atlas memory", "≤ 64", "MB", atMost(64)),
  row("B12", "New terminal to first frame, p95, 10 open", "≤ 50", "ms", atMost(50)),
  row("B13", "Host CPU, parse plus diff, worst 60 fps session", "≤ 5", "% of a core", atMost(5)),
  row("B14", "Data sent over raw PTY bytes, worst recording", "≤ 1", "×", atMost(1)),
  ...["20", "80", "200"].flatMap((rtt) => [
    row(
      `B15-key-${rtt}`,
      `Key at ${rtt} ms, p95 over the round trip`,
      "≤ 16.7",
      "ms",
      atMost(FRAME_MS),
    ),
    row(
      `B15-scroll-${rtt}`,
      `Scroll at ${rtt} ms, p95 over the round trip`,
      "≤ 16.7",
      "ms",
      atMost(FRAME_MS),
    ),
    row(
      `B15-resize-${rtt}`,
      `Resize at ${rtt} ms, p95 over the round trip`,
      "≤ 16.7",
      "ms",
      atMost(FRAME_MS),
    ),
    row(
      `B16-flood-${rtt}`,
      `Newest screen after a flood at ${rtt} ms, worst`,
      "≤ 1",
      "round trips",
      atMost(1),
    ),
    row(
      `B16-stall-${rtt}`,
      `Longest stall at ${rtt} ms ± 50%, over the link's`,
      "≤ 100",
      "ms",
      atMost(100),
    ),
    row(
      `B16-reconnect-${rtt}`,
      `Newest screen after a dropped connection at ${rtt} ms, over the handshake's`,
      "≤ 100",
      "ms",
      atMost(100),
    ),
  ]),
  row(
    "R1-wrong",
    "Resizes: frames stretched, blank or without a line, and wrong ends",
    "0",
    "",
    atMost(0),
  ),
  row("R1-behind", "Resizes: frames the picture is behind its panel, p95", "≤ 2", "", atMost(2)),
  row("R1-last-size", "Resizes: last size to the program, worst", "≤ 16.7", "ms", atMost(FRAME_MS)),
  row("B17-B5", "WebGL2: main-thread tasks over 16 ms", "0", "tasks", atMost(0)),
  pooled("B17-B5-page", "WebGL2: tasks over 16 ms, with terminals and with empty panels, all runs"),
  row("B17-B6", "WebGL2: focused terminal's frame rate", "≥ 58", "fps", atLeast(58)),
  row("B17-B9", "WebGL2: keypress to glyph, p95, idle and busy", "≤ 16.7", "ms", atMost(FRAME_MS)),
  row("B17-B10-gpu", "WebGL2: contexts per window", "1", "", (value) => value === 1),
  row("B17-B10-fallbacks", "WebGL2: renderer fallbacks", "0", "", atMost(0)),
];
