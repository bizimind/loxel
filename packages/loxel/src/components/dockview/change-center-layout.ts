/**
 * Changing the center layout of any worktree from outside it: the mounted one, or, for a worktree
 * the window does not show, the one saved for it, which is what it will show there. See
 * docs/PANELS_AND_LAYOUT.md#changing-tabs-from-the-cli.
 */
import { type DockviewApi, createDockview } from "dockview-react";

import { CENTER_LAYOUT_SCOPE, CENTER_LAYOUT_VERSION } from "@/lib/layout-key-schema";
import { type LayoutKey, activeLayoutKey } from "@/store/active-worktree";
import { getCenterApi, getCenterApiLayoutKey, subscribeCenterApi } from "@/store/tools-bar";

import { releaseClosedPanels } from "./closed-panels";
import { newGroupId } from "./group-ids";
import { layoutSnapshot } from "./layout-snapshot";
import { isOuterSwapping, replaceSavedLayout, savedLayout } from "./PersistedLayout";

/** How long a worktree switch has to mount its layout. */
const MOUNT_TIMEOUT_MS = 10_000;

/** `key`'s mounted layout, null when it is neither shown nor mounted, undefined in between. */
function centerOf(key: LayoutKey): DockviewApi | null | undefined {
  const isActive = activeLayoutKey() === key;
  if (getCenterApiLayoutKey() !== key) return isActive ? undefined : null;
  return isActive && !isOuterSwapping() ? getCenterApi() : undefined;
}

/** {@link centerOf}, once a worktree switch to or from `key` has settled. */
export async function settledCenter(key: LayoutKey): Promise<DockviewApi | null> {
  const now = centerOf(key);
  if (now !== undefined) return now;
  const settled = Promise.withResolvers<DockviewApi | null>();
  const unsubscribe = subscribeCenterApi(() => {
    const center = centerOf(key);
    if (center !== undefined) settled.resolve(center);
  });
  const timer = setTimeout(
    () => settled.reject(new Error("the worktree's layout did not load in time")),
    MOUNT_TIMEOUT_MS,
  );
  try {
    return await settled.promise;
  } finally {
    clearTimeout(timer);
    unsubscribe();
  }
}

/**
 * Run `change` on `key`'s layout, and save it. For a layout not shown, `change` gets a dockview of
 * its own, with the same tabs and groups but nothing in them, and `shown` is false.
 */
export async function changeCenterLayout<T>(
  key: LayoutKey,
  change: (api: DockviewApi, shown: boolean) => T,
): Promise<T> {
  const center = await settledCenter(key);
  if (center) return change(center, true);
  const layout = await savedLayout(CENTER_LAYOUT_SCOPE, key, CENTER_LAYOUT_VERSION);
  // Shown while its layout was being read: that one is mounted, or about to be.
  if (centerOf(key) !== null) return changeCenterLayout(key, change);

  const api = createDockview(document.createElement("div"), {
    createComponent: () => ({ element: document.createElement("div"), init: () => {} }),
    groupIdGenerator: newGroupId,
  });
  try {
    if (layout) {
      // At the size it was saved with, or the splits would lose their proportions.
      api.layout(layout.grid.width, layout.grid.height);
      api.fromJSON(layout);
    }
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
