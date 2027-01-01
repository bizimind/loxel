/** What a terminal sends a program that asked to hear of the mouse. */
import type { MouseEncoding, MouseTracking } from "@/terminal-screen/screen-model";

export type MouseAction = "down" | "up" | "move" | "wheel-up" | "wheel-down";

export interface MouseReport {
  action: MouseAction;
  /** 0 left, 1 middle, 2 right, 3 none. */
  button: number;
  /** The cell, from 1. */
  column: number;
  row: number;
  /** Pixels from the terminal's corner. */
  x: number;
  y: number;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

/** Whether a program that tracks the mouse this way hears of `report`. */
function isTracked(tracking: MouseTracking, { action, button }: MouseReport): boolean {
  switch (tracking) {
    case "none":
      return false;
    case "x10":
      return action === "down";
    case "vt200":
      return action !== "move";
    case "drag":
      return action !== "move" || button !== 3;
    case "any":
      return true;
    default:
      return tracking satisfies never;
  }
}

function eventCode(report: MouseReport, tracking: MouseTracking, encoding: MouseEncoding): number {
  const { action, button, shift, alt, ctrl } = report;
  const modifiers = tracking === "x10" ? 0 : (shift ? 4 : 0) | (alt ? 8 : 0) | (ctrl ? 16 : 0);
  if (action === "wheel-up") return modifiers | 64;
  if (action === "wheel-down") return modifiers | 65;
  if (action === "move") return modifiers | button | 32;
  // Only the SGR encodings can say which button was let go.
  if (action === "up" && encoding === "default") return modifiers | 3;
  return modifiers | button;
}

/** The sequence for `report`, or null when the program does not hear of it. */
export function encodeMouse(
  report: MouseReport,
  tracking: MouseTracking,
  encoding: MouseEncoding,
): string | null {
  if (!isTracked(tracking, report)) return null;
  const code = eventCode(report, tracking, encoding);
  if (encoding === "default") {
    const values = [code + 32, report.column + 32, report.row + 32];
    // A byte each, and input travels as text, where those above 127 would take two. Cells further
    // out cannot be named.
    if (values.some((value) => value > 127)) return null;
    return `\x1b[M${String.fromCharCode(...values)}`;
  }
  const [x, y] = encoding === "sgr" ? [report.column, report.row] : [report.x, report.y];
  return `\x1b[<${code};${x};${y}${report.action === "up" ? "m" : "M"}`;
}
