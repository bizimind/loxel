/**
 * Changing the center layout of any worktree from outside it: the mounted one, or, for a worktree
 * the window does not show, the one saved for it, which is what it will show there. See
 * docs/PANELS_AND_LAYOUT.md#changing-tabs-from-the-cli.
 */
import { type DockviewApi, createDockview } from "dockview-react";

import { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";
import type { CenterLayout } from "@/lib/panel-creators";
import { type LayoutKey, activeLayoutKey } from "@/store/active-worktree";
import { getCenterApi, getCenterApiLayoutKey, subscribeCenterApi } from "@/store/tools-bar";

import { releaseClosedPanels } from "./closed-panels";
import { newGroupId } from "./group-ids";
import { layoutSnapshot } from "./layout-snapshot";
import { replaceSavedLayout, savedLayout } from "./PersistedLayout";

/** The last queued change. Each change starts when the one before it finishes. */
let changes: Promise<unknown> = Promise.resolve();

/**
 * Queue a layout change that comes from outside the window, such as `loxel <file>` or `loxel tabs`.
 * Running them one at a time keeps their order and stops two of them from overwriting each other's
 * saved layout. `run` must not call `inOrder` itself, or it would wait forever.
 */
export function inOrder<T>(run: () => Promise<T>): Promise<T> {
  const result = changes.then(run);
  changes = result.catch(() => {});
  return result;
}

/** How long a command waits for a worktree's layout to mount. */
const MOUNT_TIMEOUT_MS = 10_000;

/** `key`'s mounted layout, null when it is neither shown nor mounted, undefined in between. */
function centerOf(key: LayoutKey): DockviewApi | null | undefined {
  const isActive = activeLayoutKey() === key;
  if (getCenterApiLayoutKey() !== key) return isActive ? undefined : null;
  // Still set while the layout of a worktree switched away from unmounts
  return isActive ? getCenterApi() : undefined;
}

/**
 * Like {@link centerOf}, but waits for a worktree switch to finish. Throws after `timeoutMs`; null
 * means no limit.
 */
export async function settledCenter(
  key: LayoutKey,
  timeoutMs: number | null = MOUNT_TIMEOUT_MS,
): Promise<DockviewApi | null> {
  const now = centerOf(key);
  if (now !== undefined) return now;
  const settled = Promise.withResolvers<void>();
  const unsubscribe = subscribeCenterApi(() => {
    if (centerOf(key) !== undefined) settled.resolve();
  });
  const timer =
    timeoutMs !== null &&
    setTimeout(
      () => settled.reject(new Error("the worktree's layout did not load in time")),
      timeoutMs,
    );
  try {
    await settled.promise;
  } finally {
    if (timer !== false) clearTimeout(timer);
    unsubscribe();
  }
  // Check again, because React StrictMode mounts the layout twice in dev.
  return settledCenter(key, timeoutMs);
}

/**
 * Run `change` on `key`'s layout, and save it. For a layout not shown, `change` gets a dockview of
 * its own, with the same tabs and groups but nothing in them, and `shown` is false.
 */
export async function changeCenterLayout<T>(
  key: LayoutKey,
  change: (api: DockviewApi, shown: boolean) => T,
  { isOpen = false }: { isOpen?: boolean } = {},
): Promise<T> {
  const center = await settledCenter(key, isOpen ? null : MOUNT_TIMEOUT_MS);
  if (center) return change(center, true);
  const useCanonical = isOpen || undefined;
  const layout = await savedLayout(CENTER_LAYOUT_SCOPE, key, CENTER_LAYOUT_VERSION, useCanonical);
  // Shown while its layout was being read: that one is mounted, or about to be.
  if (centerOf(key) !== null) return changeCenterLayout(key, change, { isOpen });

  const api = createDockview(document.createElement("div"), {
    groupIdGenerator: newGroupId,
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    createTabComponent: () => ({ element: document.createElement("div"), init: () => {} }),
  });
  try {
    // Splits need a size to keep their proportions. A new layout has none, so use the window's.
    api.layout(layout?.grid.width || window.innerWidth, layout?.grid.height || window.innerHeight);
    if (layout) api.fromJSON(layout);
    const before = JSON.stringify(layoutSnapshot(api));
    const stopReleasing = releaseClosedPanels(api, key);
    try {
      return change(api, false);
    } finally {
      stopReleasing();
      const after = layoutSnapshot(api);
      if (JSON.stringify(after) !== before) {
        replaceSavedLayout(CENTER_LAYOUT_SCOPE, key, CENTER_LAYOUT_VERSION, after);
      }
    }
  } finally {
    api.dispose();
  }
}

/**
 * Add a tab to `key`'s layout with `open` and save it, whether or not the layout is on screen.
 *
 * A window with no layout for the worktree starts from the one a closed window left. Starting empty
 * would lose those tabs, because this window's layout replaces them when it closes.
 */
export function openInLayout<T>(key: LayoutKey, open: (layout: CenterLayout) => T): Promise<T> {
  return changeCenterLayout(key, (dv) => open({ dv, layoutKey: key }), { isOpen: true });
}
