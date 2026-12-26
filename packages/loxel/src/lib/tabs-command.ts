/**
 * The window's side of `loxel tabs move|focus|close` and `loxel group` (`tabs_command_request`). Only
 * focusing a tab moves the user: the others leave them on the tab they are on, with the keyboard, and
 * a maximized group maximized. See docs/PANELS_AND_LAYOUT.md#changing-tabs-from-the-cli.
 */
import type { DockviewApi, DockviewGroupPanel, IDockviewPanel } from "dockview-react";

import type { TabTarget, TabsCommand, TabsCommandResult } from "@/api/tabs-command-model";
import type { WindowTab } from "@/api/tabs-model";
import type { WorktreeRef } from "@/api/worktree-ref";
import {
  changeCenterLayout,
  inOrder,
  settledCenter,
} from "@/components/dockview/change-center-layout";
import { askToCloseTabs } from "@/components/dockview/close-tabs-dialog";
import { showToast } from "@/components/ui/toast";
import { layoutKeyOf } from "@/store/active-worktree";
import { closeTabOf } from "@/store/closed-tabs";
import { useWorktreeStore } from "@/store/worktrees";

import { canToggleGroupMaximized } from "./center-maximize";
import { holdFocusOn, holdPanelFocus, releasePanelFocus } from "./focus-hold";
import { focusActiveCenterPanel } from "./focus-navigation";
import { FOCUS_AREA_ATTR, type FocusAreaName } from "./focus-targets";
import { frontendLog } from "./frontend-logger";
import { showWorktree } from "./open-path";
import { keepingUserFocus } from "./panel-creators";
import { pathName } from "./project-file-helpers";
import { discardEdits, hasUnsavedEdits, saveEdits } from "./unsaved-edits";
import { windowTabs } from "./window-tabs";

const uiLog = frontendLog.child("ui");

/** The command cannot be done, for a reason to print; anything else thrown is a bug. */
class Refusal extends Error {}

/** Show `worktree`, or Home for null, with the keyboard in the tab it shows. */
export async function goToWorktree(worktree: WorktreeRef | null): Promise<void> {
  releasePanelFocus();
  if (worktree) await showWorktree(worktree);
  else useWorktreeStore.getState().showHome();
  if (await settledCenter(layoutKeyOf(worktree))) focusActiveCenterPanel();
}

/**
 * Run `command` on `worktree`'s tabs in this window. It is queued behind earlier opens, so that
 * `loxel a.ts && loxel tabs move ...` finds the tab.
 */
export function runTabsCommand(
  worktree: WorktreeRef,
  command: TabsCommand,
): Promise<TabsCommandResult> {
  return inOrder(() => runNext(worktree, command));
}

async function runNext(worktree: WorktreeRef, command: TabsCommand): Promise<TabsCommandResult> {
  try {
    if (command.action === "close") return await askToClose(worktree, command.tabs);
    await run(worktree, command);
    return { failures: [] };
  } catch (err) {
    if (err instanceof Refusal) return { failures: [err.message] };
    throw err;
  }
}

async function run(
  worktree: WorktreeRef,
  command: Exclude<TabsCommand, { action: "close" }>,
): Promise<void> {
  switch (command.action) {
    case "move":
      await change(worktree, (dv) => moveTab(dv, command.tab, command.target));
      return;
    case "focus":
      await focusTab(worktree, command.tab);
      return;
    case "merge-groups":
      await change(worktree, (dv) => mergeGroups(dv, command.group, command.into));
      return;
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
      return;
    case "restore":
      await changeCenterLayout(layoutKeyOf(worktree), (dv) => {
        if (dv.hasMaximizedGroup()) keepingUserPlace(dv, () => dv.exitMaximizedGroup());
      });
      return;
    default: {
      const _exhaustive: never = command;
      throw new Error(`Unknown tabs command: ${String(_exhaustive)}`);
    }
  }
}

// -- Leaving the user where they are --

function change<T>(worktree: WorktreeRef | null, fn: (dv: DockviewApi) => T): Promise<T> {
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
function names(ref: string, id: string, group: string): boolean {
  return ref === id || ref === `${group}/${id}`;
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

const noTab = (ref: string) => `no open tab ${ref} in this worktree`;

function tabNamed(dv: DockviewApi, ref: string): IDockviewPanel {
  const panel = findTab(dv, ref);
  if (!panel) throw new Refusal(noTab(ref));
  return panel;
}

// -- The commands --

/** The group and index `target` names for `panel`. The index is among the group's other tabs. */
function resolveTarget(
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
  const beside = tabNamed(dv, isBefore ? target.before : target.after);
  if (beside === panel) throw new Refusal("a tab cannot be moved next to itself");
  const index = others(beside.group).indexOf(beside);
  return { group: beside.group, index: isBefore ? index : index + 1 };
}

function moveTab(dv: DockviewApi, ref: string, target: TabTarget): void {
  const panel = tabNamed(dv, ref);
  const { group, index } = resolveTarget(dv, panel, target);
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

/**
 * Take the user to tab `id` of `worktree` (null: Home), with the keyboard, switching there if needed.
 * Resolves to why the tab is not shown, if it isn't: it is `gone`, or the window went `elsewhere`
 * meanwhile.
 */
export async function goToTab(
  worktree: WorktreeRef | null,
  id: string,
): Promise<"shown" | "gone" | "elsewhere"> {
  releasePanelFocus();
  if (worktree) await showWorktree(worktree);
  else useWorktreeStore.getState().showHome();
  const center = await settledCenter(layoutKeyOf(worktree));
  if (!center) return "elsewhere";
  const panel = center.getPanel(id);
  if (!panel) return "gone";
  panel.api.setActive();
  focusActiveCenterPanel();
  return "shown";
}

async function focusTab(worktree: WorktreeRef, ref: string): Promise<void> {
  // Before switching worktrees: a tab that is not there must leave the user where they are.
  const { tabs } = await windowTabs(worktree);
  const tab = tabs.find(({ id, group }) => names(ref, id, group));
  if (!tab) throw new Refusal(noTab(ref));

  const result = await goToTab(worktree, tab.id);
  if (result === "elsewhere") throw new Refusal("the window went to another worktree meanwhile");
  if (result === "gone") throw new Refusal(noTab(ref));
}

// -- Closing --

/**
 * Ask the user to close `refs`, and close them once they agree. Resolves as soon as they are asked:
 * they may be away, and other commands must not wait for them.
 */
async function askToClose(worktree: WorktreeRef, refs: string[]): Promise<TabsCommandResult> {
  const { tabs } = await windowTabs(worktree);
  const found = new Map<string, WindowTab>();
  const failures: string[] = [];
  for (const ref of refs) {
    const tab = tabs.find(({ id, group }) => names(ref, id, group));
    if (tab) found.set(tab.id, tab);
    else failures.push(noTab(ref));
  }
  if (found.size === 0) return { failures };
  void closeOnceAgreed(worktree, [...found.values()]).catch((err: unknown) => {
    uiLog.error("Could not close tabs", { error: err instanceof Error ? err : undefined });
    showToast("Could not close the tabs");
  });
  return { failures, asked: true };
}

/**
 * Show a tab, then ask the user to close it: they can only decide about a tab they see, and only a
 * shown tab is known to have unsaved edits. `message` says what closing it means.
 */
export async function showAndAskToClose(
  worktree: WorktreeRef | null,
  id: string,
  message: (isUnsaved: boolean) => string,
): Promise<"shown" | "gone" | "elsewhere"> {
  const result = await inOrder(() => goToTab(worktree, id));
  if (result !== "shown") return result;
  const tab = (await windowTabs(worktree)).tabs.find((open) => open.id === id);
  if (!tab) return "gone";
  const agreed = await closeOnceAgreed(worktree, [tab], message(hasUnsavedEdits(worktree, tab)));
  // The user stays on the tab, so it has the keyboard.
  if (!agreed) focusActiveCenterPanel();
  return "shown";
}

/** Ask the user, then close `tabs`. Resolves to false if they cancel. */
async function closeOnceAgreed(
  worktree: WorktreeRef | null,
  tabs: WindowTab[],
  message?: string,
): Promise<boolean> {
  const answer = await askToCloseTabs({
    worktree: worktree ? pathName(worktree.path) : "Home",
    message,
    tabs: tabs.map((tab) => ({
      title: tab.title,
      isTerminal: tab.type === "terminal",
      isUnsaved: hasUnsavedEdits(worktree, tab),
    })),
  });
  if (answer === "cancel") return false;
  const closing: WindowTab[] = [];
  for (const tab of tabs) {
    if (answer === "discard") discardEdits(worktree, tab);
    if (answer === "save" && !(await saveEdits(worktree, tab))) {
      showToast(`Could not save ${tab.title}, so its tab stays open`);
      continue;
    }
    closing.push(tab);
  }
  await closeTabsNow(
    worktree,
    closing.map(({ id }) => id),
  );
  return true;
}

/** Close tabs without asking the user. `worktree` is null for Home. */
export function closeTabsNow(worktree: WorktreeRef | null, ids: readonly string[]): Promise<void> {
  return inOrder(() =>
    change(worktree, (dv) => {
      for (const id of ids) {
        // It may have closed while the user was deciding.
        const panel = dv.getPanel(id);
        if (panel) closeTabOf(layoutKeyOf(worktree), panel);
      }
    }),
  );
}
