/** Geometry of the editor area's groups, for moving focus and panels between them. */
import type { DockviewApi, DockviewGroupPanel } from "dockview-react";

export type MoveDirection = "right" | "left" | "up" | "down";

/**
 * Find the nearest group adjacent to `sourceGroup` in the given direction.
 * Returns null if no group exists in that direction, or is on screen: a maximized group hides the
 * others.
 */
export function findAdjacentCenterGroup(
  api: DockviewApi,
  sourceGroup: DockviewGroupPanel,
  direction: MoveDirection,
): DockviewGroupPanel | null {
  if (api.hasMaximizedGroup()) return null;

  const sourceRect = sourceGroup.element.getBoundingClientRect();
  const sourceCx = sourceRect.left + sourceRect.width / 2;
  const sourceCy = sourceRect.top + sourceRect.height / 2;

  let best: DockviewGroupPanel | null = null;
  let bestDist = Infinity;

  for (const group of api.groups) {
    if (group === sourceGroup) continue;
    if (group.panels.length === 0) continue;

    const rect = group.element.getBoundingClientRect();

    let inDirection = false;
    switch (direction) {
      case "right":
        inDirection = rect.left >= sourceRect.right - 1;
        break;
      case "left":
        inDirection = rect.right <= sourceRect.left + 1;
        break;
      case "down":
        inDirection = rect.top >= sourceRect.bottom - 1;
        break;
      case "up":
        inDirection = rect.bottom <= sourceRect.top + 1;
        break;
      default: {
        const _exhaustive: never = direction;
        throw new Error(`Unknown move direction: ${String(_exhaustive)}`);
      }
    }
    if (!inDirection) continue;

    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dist = Math.hypot(cx - sourceCx, cy - sourceCy);
    if (dist < bestDist) {
      bestDist = dist;
      best = group;
    }
  }

  return best;
}
