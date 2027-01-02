/**
 * The terminals the server runs, as `GET /api/terminals` reports them: what the update warning, the
 * confirmations before an update install and a quit, and the terminal tabs show about them. The
 * server builds it and its clients (the renderer, and Electron main for the quit) parse it, so all
 * use this schema.
 */
import { z } from "zod";

/** The dockview id of a terminal's panel, which keeps it when the terminal is restarted. */
export function terminalPanelId(terminalId: string): string {
  return `terminal-${terminalId}`;
}

export const RunningTerminalSchema = z.object({
  id: z.string(),
  /** The worktree the terminal belongs to, or null for a Home terminal. */
  worktreePath: z.string().nullable(),
  /** The directory its shell started in. */
  cwd: z.string(),
  /**
   * It runs in a terminal host of another build than the server's: one another version of Loxel
   * started. A new shell (Restart Terminal) runs in the current one.
   */
  otherHostBuild: z.boolean(),
  /** Whether everything in it is frozen, until the user resumes it. */
  isFrozen: z.boolean(),
  /**
   * The program in its foreground, null when the shell is at its prompt. Present only when asked
   * for (`?programs`) and its terminal host can tell (capability `foregroundProcess`).
   */
  program: z.string().nullable().optional(),
  /** The known program its tab shows the logo of (`TERMINAL_PROGRAMS`), null if it runs none. */
  knownProgram: z.string().nullable().optional(),
});
export type RunningTerminal = z.infer<typeof RunningTerminalSchema>;

/** The body of `POST /api/terminals/frozen`. */
export const SetTerminalFrozenBodySchema = z.object({ id: z.string(), isFrozen: z.boolean() });

export const RunningTerminalsSchema = z.object({ terminals: z.array(RunningTerminalSchema) });
export type RunningTerminals = z.infer<typeof RunningTerminalsSchema>;
