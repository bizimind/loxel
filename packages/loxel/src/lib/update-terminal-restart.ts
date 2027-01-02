/**
 * What the update UI says about the terminals an update restarts: the warning on the right tools bar's Update button and
 * Settings > General, and the confirmation before Install & Restart. See docs/ELECTRON.md#updates.
 */
import type { RunningTerminal } from "@/api/running-terminals-model";
import type { RestartsTerminals, UpdateState } from "@/api/update-model";
import { type BusyTerminal, busyTerminals, terminalCount } from "@/lib/busy-terminals";

/** Whether the update `status` is about restarts the terminals; false when there is none. */
export function restartsTerminalsOf(status: UpdateState | undefined): RestartsTerminals {
  if (
    status?.state === "available" ||
    status?.state === "downloading" ||
    status?.state === "ready"
  ) {
    return status.restartsTerminals;
  }
  return false;
}

/** The warning for an update, or null when it restarts no terminal. */
export function terminalRestartWarning(
  restartsTerminals: RestartsTerminals,
  count: number,
): string | null {
  if (restartsTerminals === false || count === 0) return null;
  return restartsTerminals === true
    ? `This update restarts ${terminalCount(count)}`
    : `This update may restart ${terminalCount(count)}`;
}

export interface TerminalRestartConfirmation {
  title: string;
  message: string;
  /**
   * The terminals with a program running, where their terminal host can tell (capability
   * `foregroundProcess`). A terminal whose host cannot is counted in `message` only.
   */
  busy: BusyTerminal[];
}

/** What to ask before installing `version`, or null when it restarts no terminal. */
export function terminalRestartConfirmation(
  version: string,
  restartsTerminals: RestartsTerminals,
  running: readonly RunningTerminal[],
): TerminalRestartConfirmation | null {
  if (restartsTerminals === false || running.length === 0) return null;
  const them = running.length === 1 ? "it" : `all ${running.length}`;
  return {
    title: terminalRestartWarning(restartsTerminals, running.length) ?? "",
    message:
      restartsTerminals === true
        ? `Version ${version} cannot take over the terminals running now, so installing it ends ${them}.`
        : `Version ${version} does not say whether it can take over the terminals running now. If it cannot, installing it ends ${them}.`,
    busy: busyTerminals(running),
  };
}
