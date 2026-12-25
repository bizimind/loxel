/**
 * The window's side of `loxel tabs move|focus|close` and `loxel group` (`tabs_command_request`). Only
 * focusing a tab moves the user: the others leave them on the tab they are on, with the keyboard, and
 * a maximized group maximized. See docs/PANELS_AND_LAYOUT.md#changing-tabs-from-the-cli.
 */
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from "dockview-react";

import * as api from "@/api/client";
import type { TabTarget, TabsCommand, TabsCommandResult } from "@/api/tabs-command-model";
import type { WorktreeRef } from "@/api/worktree-ref";
import { changeCenterLayout, settledCenter } from "@/components/dockview/change-center-layout";
import { endTerminal } from "@/components/dockview/closed-panels";
import { layoutKeyOf } from "@/store/active-worktree";
import { closeBrowserPage } from "@/store/browser-pages";
import { closeTabOf } from "@/store/closed-tabs";
import { type PendingOpen, getWorktreeUI } from "@/store/worktree-ui";

import { canToggleGroupMaximized } from "./center-maximize";
import { holdFocusOn, holdPanelFocus, releasePanelFocus } from "./focus-hold";
import { focusActiveCenterPanel } from "./focus-navigation";
import { FOCUS_AREA_ATTR, type FocusAreaName } from "./focus-targets";
import { cancelPendingOpen, opensFinished, showWorktree } from "./open-path";
import { keepingUserFocus } from "./panel-creators";
import { hasUnsavedEdits } from "./unsaved-edits";
import { waitingTab, windowTabs } from "./window-tabs";

/** The command cannot be done, for a reason to print; anything else thrown is a bug. */
class Refusal extends Error {}

/** The commands so far: each runs once the last has finished. */
let commandChain: Promise<unknown> = Promise.resolve();

/**
 * Run `command` on `worktree`'s tabs in this window, after those before it: two that change a saved
 * layout at once would each save their own copy, and the later one undo the other.
 */
export function runTabsCommand(
  worktree: WorktreeRef,
  command: TabsCommand,
): Promise<TabsCommandResult> {
  const result = commandChain.then(() => runNext(worktree, command));
  commandChain = result.catch(() => {});
  return result;
}

async function runNext(worktree: WorktreeRef, command: TabsCommand): Promise<TabsCommandResult> {
  // So that `loxel a.ts && loxel tabs move ...` finds the tab.
  await opensFinished();
  try {
    return { failures: await run(worktree, command) };
  } catch (err) {
    if (err instanceof Refusal) return { failures: [err.message] };
    throw err;
  }
}

/** Resolves to what could not be done, when some of it was. */
async function run(worktree: WorktreeRef, command: TabsCommand): Promise<string[]> {
  switch (command.action) {
    case "move":
      await change(worktree, (dv) => moveTab(worktree, dv, command.tab, command.target));
      return [];
    case "focus":
      await focusTab(worktree, command.tab);
      return [];
    case "close":
      return closeTabs(worktree, command.tabs, command.force);
    case "merge-groups":
      await change(worktree, (dv) => mergeGroups(dv, command.group, command.into));
      return [];
    case "maximize":
      await changeCenterLayout(layoutKeyOf(worktree), (dv, shown) => {
        // Not saved with a layout (`layoutSnapshot`), so there is nothing to change.
        if (!shown) {
          throw new Refusal(
            "only the worktree the window shows can have a maximized group: focus one of its tabs first",
          );
        }
        maximize(dv, command.target);
      });
      return [];
    case "restore":
      await changeCenterLayout(layoutKeyOf(worktree), (dv) => {
        if (dv.hasMaximizedGroup()) keepingUserPlace(dv, () => dv.exitMaximizedGroup());
      });
      return [];
    default: {
      const _exhaustive: never = command;
      throw new Error(`Unknown tabs command: ${String(_exhaustive)}`);
    }
  }
}

// -- Leaving the user where they are --

function change<T>(worktree: WorktreeRef, fn: (dv: DockviewApi) => T): Promise<T> {
  return changeCenterLayout(layoutKeyOf(worktree), (dv, shown) =>
    shown
      ? keepingMaximized(dv, () => keepingUserPlace(dv, () => fn(dv)))
      : keepingUserFocus(dv, false, () => fn(dv)),
  );
}

/** Maximize the group that was again if `fn` ended that, unless the user's tab left it. */
function keepingMaximized<T>(dv: DockviewApi, fn: () => T): T {
  const maximized = dv.groups.find((group) => group.api.isMaximized());
  const result = fn();
  const isLost = maximized && !maximized.api.isMaximized();
  if (isLost && dv.activeGroup === maximized && canToggleGroupMaximized(dv, maximized)) {
    maximized.api.maximize();
  }
  return result;
}

/**
 * Run `fn` leaving the active tab active and the keyboard where it is. When the active tab goes, the
 * one that takes its place does not get the keyboard: what the user types must not land in a tab they
 * did not choose.
 */
function keepingUserPlace<T>(dv: DockviewApi, fn: () => T): T {
  const active = dv.activePanel;
  const focused = document.activeElement;
  const wasInCenter = isInCenter(focused);
  const result = keepingUserFocus(dv, false, fn);
  holdFocus(focused, dv.activePanel === active || !wasInCenter);
  return result;
}

/** Keep panels from taking the keyboard from `focused`, or, unless `keeps`, take it from there too. */
function holdFocus(focused: Element | null, keeps: boolean): void {
  if (keeps && focused instanceof HTMLElement && focused !== document.body && focused.isConnected) {
    holdFocusOn(focused);
  } else {
    holdPanelFocus();
  }
}

/** Whether `element` is part of a center tab. Browser pages are kept outside the layout's element. */
function isInCenter(element: Element | null): boolean {
  const center: FocusAreaName = "center";
  return Boolean(element?.closest(`webview, [${FOCUS_AREA_ATTR}="${center}"]`));
}

// -- Naming tabs and groups --

/** Whether `ref` names the tab `id`, in `group`: by its id, or as `<group>/<id>`. */
function names(ref: string, id: string, group: string | null): boolean {
  return ref === id || (group !== null && ref === `${group}/${id}`);
}

/** Incognito tabs are never listed, so none is found either. */
function findTab(dv: DockviewApi, ref: string): IDockviewPanel | undefined {
  return dv.panels.find(
    (panel) => !panel.params?.incognito && names(ref, panel.id, panel.group.id),
  );
}

function findGroup(dv: DockviewApi, ref: string): DockviewGroupPanel | undefined {
  return dv.groups.find((group) => group.id === ref);
}

function groupNamed(dv: DockviewApi, ref: string): DockviewGroupPanel {
  const group = findGroup(dv, ref);
  if (!group) throw new Refusal(`no group ${ref} in this worktree`);
  return group;
}

/**
 * The opens waiting for the worktree to be shown whose tab will be `id`. There can be several, and
 * the tab can be open already: a file opened again is listed once.
 */
function findWaiting(worktree: WorktreeRef, id: string): PendingOpen[] {
  const { pendingOpens } = getWorktreeUI(worktree).getState();
  return pendingOpens.filter((open) => waitingTab(open).some((tab) => tab.id === id));
}

const noTab = (ref: string) => `no open tab ${ref} in this worktree`;

function placedTab(worktree: WorktreeRef, dv: DockviewApi, ref: string): IDockviewPanel {
  const panel = findTab(dv, ref);
  if (panel) return panel;
  throw new Refusal(
    findWaiting(worktree, ref).length > 0
      ? `${ref} is in no group yet: its tab is created when the worktree is next shown`
      : noTab(ref),
  );
}

// -- The commands --

/** The group and index `target` names for `panel`. The index is among the group's other tabs. */
function resolveTarget(
  worktree: WorktreeRef,
  dv: DockviewApi,
  panel: IDockviewPanel,
  target: TabTarget,
): { group: DockviewGroupPanel; index: number } {
  const others = (group: DockviewGroupPanel) => group.panels.filter((other) => other !== panel);
  if ("group" in target) {
    const group = groupNamed(dv, target.group);
    return { group, index: target.first ? 0 : others(group).length };
  }
  const isBefore = "before" in target;
  const beside = placedTab(worktree, dv, isBefore ? target.before : target.after);
  if (beside === panel) throw new Refusal("a tab cannot be moved next to itself");
  const index = others(beside.group).indexOf(beside);
  return { group: beside.group, index: isBefore ? index : index + 1 };
}

function moveTab(worktree: WorktreeRef, dv: DockviewApi, ref: string, target: TabTarget): void {
  const panel = placedTab(worktree, dv, ref);
  const { group, index } = resolveTarget(worktree, dv, panel, target);
  const isInFront = panel.group === group && group.activePanel === panel;
  panel.api.moveTo({ group, position: "center", index, skipSetActive: true });
  // Reordered within its group, it stays in front, which `skipSetActive` alone would undo.
  if (isInFront) panel.api.setActive();
}

function mergeGroups(dv: DockviewApi, ref: string, intoRef: string): void {
  const from = groupNamed(dv, ref);
  const into = groupNamed(dv, intoRef);
  if (from === into) throw new Refusal(`cannot merge group ${ref} into itself`);
  // The group goes with its last tab.
  for (const panel of [...from.panels]) {
    panel.api.moveTo({
      group: into,
      position: "center",
      index: into.panels.length,
      skipSetActive: true,
    });
  }
}

function maximize(dv: DockviewApi, ref: string): void {
  const tab = findTab(dv, ref);
  const group = tab?.group ?? findGroup(dv, ref);
  const panel = tab ?? group?.activePanel;
  if (!group || !panel) throw new Refusal(`no open tab or group ${ref} in this worktree`);
  if (!canToggleGroupMaximized(dv, group)) {
    throw new Refusal(
      group.api.location.type === "grid"
        ? "there is no other group to hide"
        : "a floating group cannot be maximized",
    );
  }
  // The maximized group must hold the active tab, so this can change which tab that is.
  const focused = document.activeElement;
  const keepsFocus = dv.activePanel === panel || !isInCenter(focused);
  panel.api.setActive();
  if (!group.api.isMaximized()) group.api.maximize();
  holdFocus(focused, keepsFocus);
}

async function focusTab(worktree: WorktreeRef, ref: string): Promise<void> {
  // Before switching worktrees: a tab that is not there must leave the user where they are.
  const { tabs } = await windowTabs(worktree);
  const tab = tabs.find(({ id, group }) => names(ref, id, group));
  if (!tab) throw new Refusal(noTab(ref));

  releasePanelFocus();
  await showWorktree(worktree);
  const center = await settledCenter(layoutKeyOf(worktree));
  if (!center) throw new Refusal("the window went to another worktree meanwhile");
  await pendingOpensPlaced(worktree);
  const panel = center.getPanel(tab.id);
  if (!panel) throw new Refusal(noTab(ref));
  panel.api.setActive();
  focusActiveCenterPanel();
}

/** Resolves once the layout that just mounted has created the tabs that waited for it. */
async function pendingOpensPlaced(worktree: WorktreeRef): Promise<void> {
  const store = getWorktreeUI(worktree);
  if (store.getState().pendingOpens.length === 0) return;
  const placed = Promise.withResolvers<void>();
  // Emptied at once, and the tabs created before anything else runs.
  const unsubscribe = store.subscribe(({ pendingOpens }) => {
    if (pendingOpens.length === 0) placed.resolve();
  });
  await placed.promise;
  unsubscribe();
}

/** Close each tab that can be; resolves to why the others stay open. */
async function closeTabs(worktree: WorktreeRef, refs: string[], force: boolean): Promise<string[]> {
  // First, so that what the terminals run is not asked long before they close.
  await settledCenter(layoutKeyOf(worktree));
  const busy = force ? () => null : await busyTerminal(worktree);
  return change(worktree, (dv) => {
    // Once each: a tab named twice, in either form, would be reported missing the second time.
    const byTab = new Map(refs.map((ref) => [findTab(dv, ref)?.id ?? ref, ref]));
    return [...byTab.values()].flatMap((ref) => {
      const problem = closeTab(worktree, dv, ref, busy);
      return problem === null ? [] : [problem];
    });
  });
}

type BusyCheck = (terminalId: string) => string | null;

/** Tells why a terminal must not be closed: what it runs. */
async function busyTerminal({ server }: WorktreeRef): Promise<BusyCheck> {
  const running = await api.getRunningTerminals(server, { programs: true });
  const programs = new Map(running.map(({ id, program }) => [id, program]));
  return (terminalId) => {
    // Its shell ended, or it is at its prompt.
    if (!programs.has(terminalId)) return null;
    const program = programs.get(terminalId);
    if (program === null) return null;
    return program === undefined
      ? "it may be running a program (--force closes it anyway)"
      : `${program} is running in it (--force closes it anyway)`;
  };
}

/** Returns why the tab stays open, or null once it is closed. */
function closeTab(
  worktree: WorktreeRef,
  dv: DockviewApi,
  ref: string,
  busy: BusyCheck,
): string | null {
  const panel = findTab(dv, ref);
  if (!panel) return closeWaiting(worktree, ref, busy);
  if (hasUnsavedEdits(worktree, panel)) return `${ref} stays open: it has unsaved edits`;
  const terminalId: unknown = panel.params?.terminalId;
  const reason = typeof terminalId === "string" ? busy(terminalId) : null;
  if (reason) return `${ref} stays open: ${reason}`;
  closeTabOf(layoutKeyOf(worktree), panel);
  // Or the tab would come back with the worktree.
  for (const open of findWaiting(worktree, panel.id)) cancelPendingOpen(worktree, open);
  return null;
}

/** Close a tab before it is created: give up its open, and end what already runs for it. */
function closeWaiting(worktree: WorktreeRef, ref: string, busy: BusyCheck): string | null {
  const opens = findWaiting(worktree, ref);
  if (opens.length === 0) return noTab(ref);
  for (const open of opens) {
    if (open.kind === "terminal") {
      const { terminalId } = open.terminal;
      const reason = busy(terminalId);
      if (reason) return `${ref} stays open: ${reason}`;
      endTerminal(worktree.server, terminalId);
    }
    if (open.kind === "url") closeBrowserPage(ref);
    cancelPendingOpen(worktree, open);
  }
  return null;
}
