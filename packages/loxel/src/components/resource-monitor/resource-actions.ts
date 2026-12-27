/** The actions of the Resource Monitor's rows. Stopping something asks the user first. */
import * as api from "@/api/client";
import { localServerId } from "@/api/local-server";
import { type WorktreeRef, worktreeRef } from "@/api/worktree-ref";
import { inOrder } from "@/components/dockview/change-center-layout";
import { requestConfirmation } from "@/components/ui/confirm-dialog-host";
import { showToast } from "@/components/ui/toast";
import { frontendLog } from "@/lib/frontend-logger";
import type { MonitorTab, ResourceNode, RevealTarget } from "@/lib/resource-tree";
import { goToTab, goToWorktree, showAndAskToClose } from "@/lib/tabs-command";
import { WINDOW_ID } from "@/lib/window-id";

const log = frontendLog.child("ui");

function placeOf({ worktreePath }: MonitorTab): WorktreeRef | null {
  return worktreePath === null ? null : worktreeRef(localServerId(), worktreePath);
}

/** Show the tab or worktree a row is in. */
export async function reveal(target: RevealTarget): Promise<void> {
  if (target.kind === "tab") {
    await showMonitorTab(target.tab);
    return;
  }
  const { path } = target;
  try {
    const place = path === null ? null : worktreeRef(localServerId(), path);
    await inOrder(() => goToWorktree(place));
  } catch (err) {
    log.error("Could not show a worktree", { error: err });
    showToast("Could not show that worktree");
  }
}

/** Show a tab in the window that has it open. */
async function showMonitorTab(tab: MonitorTab): Promise<void> {
  const place = placeOf(tab);
  try {
    if (tab.windowId === WINDOW_ID) {
      const result = await inOrder(() => goToTab(place, tab.id));
      if (result === "gone") showToast("That tab is no longer open.", "info");
      return;
    }
    if (place === null) {
      // Only a worktree's tabs can be shown from another window.
      showToast(`${tab.title} is open in Home, in another Loxel window.`, "info");
      return;
    }
    const { failures } = await api.postTabsCommand(place, tab.windowId, {
      action: "focus",
      tab: tab.id,
    });
    showToast(failures[0] ?? `${tab.title} is showing in another Loxel window.`, "info");
  } catch (err) {
    log.error("Could not show a tab", { error: err });
    showToast("Could not show that tab");
  }
}

const others = (count: number) => (count === 1 ? "1 other process" : `${count} other processes`);

/** `endTerminal` is for a terminal that has no tab. */
export type StopKind = "end" | "endTerminal" | "closeTab" | "restart";

/** How a row can be stopped, or null if it cannot. */
export function stopKind(node: ResourceNode): StopKind | null {
  // The history is about the past. What still runs is acted on in the live monitor.
  if (node.peak !== undefined) return null;
  const isTab = node.kind === "terminal" || node.kind === "tab" || node.kind === "browserPage";
  // A tab open in another window can only be closed there.
  if (isTab && node.tab) return node.tab.windowId === WINDOW_ID ? "closeTab" : null;
  if (node.terminalId !== undefined) return node.isShown ? null : "endTerminal";
  if (node.languageServer) return "restart";
  return node.processes ? "end" : null;
}

const CONFIRM_LABELS: Record<Exclude<StopKind, "closeTab">, string> = {
  end: "End Process",
  endTerminal: "Close Terminal",
  restart: "Restart Language Server",
};

function endedShell({ size }: ResourceNode): string {
  if (size === 0) return "Nothing was running in it.";
  return size > 1
    ? `Its shell ends, with ${others(size - 1)} running in it.`
    : "Its shell ends. Nothing else is running in it.";
}

/** Show the row's tab, and ask there whether to close it. */
export async function closeNodeTab(node: ResourceNode): Promise<void> {
  const { tab, kind } = node;
  if (!tab) return;
  try {
    const result = await showAndAskToClose(placeOf(tab), tab.id, (isUnsaved) => {
      if (kind === "terminal") return endedShell(node);
      if (kind === "browserPage") return "Anything you have not saved on the page is lost.";
      return isUnsaved ? "It has unsaved changes." : "You can reopen it later.";
    });
    if (result === "gone") showToast("That tab is no longer open.", "info");
  } catch (err) {
    log.error("Could not close a tab", { error: err });
    showToast("Could not close that tab");
  }
}

function question(node: ResourceNode, kind: Exclude<StopKind, "closeTab">) {
  const below = node.size - 1;
  switch (kind) {
    case "endTerminal":
      return { title: `Close ${node.label}?`, description: endedShell(node) };
    case "restart":
      return {
        title: `Restart ${node.label}?`,
        description: "It loads the project again, so its features are away for a moment.",
      };
    case "end": {
      const count = node.count ?? 1;
      const started =
        "They are asked to exit, and stopped if they are still running after 3 seconds.";
      return count > 1
        ? {
            title: `End ${count} ${node.label} processes?`,
            description: `They end with everything they started. ${started}`,
          }
        : {
            title: `End ${node.label} (${node.processes?.[0]?.pid})?`,
            description: [
              // The command tells processes of the same name apart.
              ...(node.detail ? [`${node.detail}.`] : []),
              below > 0
                ? `It ends with ${others(below)} it started. ${started}`
                : "It is asked to exit, and stopped if it is still running after 3 seconds.",
            ].join(" "),
          };
    }
    default: {
      const _exhaustive: never = kind;
      throw new Error(`Unknown stop: ${String(_exhaustive)}`);
    }
  }
}

/** Freeze or resume a terminal. It loses nothing, so the user is not asked. */
export async function setNodeFrozen(node: ResourceNode, isFrozen: boolean): Promise<void> {
  if (node.terminalId === undefined) return;
  await api.setTerminalFrozen(localServerId(), node.terminalId, isFrozen);
}

/** Ask the user, then stop `node`. */
export async function stopNode(
  node: ResourceNode,
  kind: Exclude<StopKind, "closeTab">,
): Promise<void> {
  const confirmed = await requestConfirmation({
    ...question(node, kind),
    confirmLabel: CONFIRM_LABELS[kind],
    destructive: true,
  });
  if (!confirmed) return;
  const server = localServerId();
  if (kind === "endTerminal" && node.terminalId !== undefined) {
    api.sendTo(server, { type: "terminal_destroy", id: node.terminalId });
  } else if (kind === "restart" && node.languageServer) {
    const { name, worktreePath } = node.languageServer;
    await api.restartLanguageServer(server, name, worktreePath);
  } else if (node.processes) {
    const { ending } = await api.endProcesses(server, node.processes);
    if (ending === 0) {
      throw new Error(`${node.label} was not ended: it has exited, or Loxel itself runs below it.`);
    }
  }
}
