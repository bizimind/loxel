import * as api from "@/api/client";
import type { ServerId } from "@/api/worktree-ref";
import { showToast } from "@/components/ui/toast";
import { frontendLog } from "@/lib/frontend-logger";

const log = frontendLog.child("terminal");

/** Resume a frozen terminal, from its own tab. */
export async function resumeTerminal(server: ServerId, terminalId: string): Promise<void> {
  try {
    await api.setTerminalFrozen(server, terminalId, false);
  } catch (err) {
    log.error("Could not resume a terminal", { error: err });
    showToast("Could not resume the terminal");
  }
}
