/**
 * One-time conversion of the tool zones' state as the outer dockview stored it (a serialized
 * dockview grid around the `centerHost` panel) into the zones' own state, for a worktree whose
 * zones were never stored on their own. Reads untrusted stored JSON, so every node is narrowed.
 */
import { isRecord } from "@/lib/is-record";
import { type SidebarZone, ZONE_INITIAL_SIZES } from "@/store/panel-config";

/** The editor area's panel in the outer dockview: the zones are laid out around it. */
const CENTER_HOST_ID = "centerHost";

/** A zone as the outer grid held it, before validation (`parseZoneState`) checks the panels. */
export interface LegacyZoneSlot {
  entries: string[];
  active: string | null;
  size: number;
}
export type LegacyZoneState = Record<SidebarZone, LegacyZoneSlot>;

type Orientation = "HORIZONTAL" | "VERTICAL";

interface GridNode {
  type: "leaf" | "branch";
  data: unknown;
  size: number;
  visible: boolean;
}

interface LeafView {
  views: string[];
  activeView: string | null;
}

function asNode(value: unknown): GridNode | null {
  if (!isRecord(value)) return null;
  if (value.type !== "leaf" && value.type !== "branch") return null;
  return {
    type: value.type,
    data: value.data,
    size: typeof value.size === "number" && Number.isFinite(value.size) ? value.size : 0,
    visible: value.visible !== false,
  };
}

function leafView(node: GridNode): LeafView {
  const data = isRecord(node.data) ? node.data : {};
  const views = Array.isArray(data.views)
    ? data.views.filter((v): v is string => typeof v === "string")
    : [];
  const activeView = typeof data.activeView === "string" ? data.activeView : null;
  return { views, activeView };
}

function children(node: GridNode): GridNode[] {
  if (node.type !== "branch" || !Array.isArray(node.data)) return [];
  return node.data.map(asNode).filter((n): n is GridNode => n !== null);
}

function leaves(node: GridNode): GridNode[] {
  return node.type === "leaf" ? [node] : children(node).flatMap(leaves);
}

function holdsCenter(node: GridNode): boolean {
  return leaves(node).some((leaf) => leafView(leaf).views.includes(CENTER_HOST_ID));
}

const flip = (o: Orientation): Orientation => (o === "HORIZONTAL" ? "VERTICAL" : "HORIZONTAL");

/**
 * The zone of a subtree beside the one holding the center: in a row, before it is the left zone;
 * in a column, after it is the bottom zone (above the center there is no zone, so a subtree there
 * is taken for the left one). After it in a row was the right zone, which is no more: null, and its
 * panels go back to their own zone (`parseZoneState`).
 */
function zoneBeside(orientation: Orientation, before: boolean): SidebarZone | null {
  if (orientation === "HORIZONTAL") return before ? "left" : null;
  return before ? "left" : "bottom";
}

/**
 * The zones a serialized outer dockview layout held, or null when it doesn't look like one (no
 * grid, or no `centerHost` panel). Each zone gets the panels of the groups beside the center in its
 * direction, in order; its open panel is its group's active one unless the group was collapsed
 * (size 0, or hidden), and its size is the group's when it was open.
 */
export function zoneStateFromOuterLayout(layout: unknown): LegacyZoneState | null {
  if (!isRecord(layout) || !isRecord(layout.grid)) return null;
  const root = asNode(layout.grid.root);
  if (!root || !holdsCenter(root)) return null;
  const rootOrientation: Orientation =
    layout.grid.orientation === "VERTICAL" ? "VERTICAL" : "HORIZONTAL";

  const state: LegacyZoneState = {
    left: { entries: [], active: null, size: ZONE_INITIAL_SIZES.left },
    bottom: { entries: [], active: null, size: ZONE_INITIAL_SIZES.bottom },
  };
  const sized = new Set<SidebarZone>();

  const take = (zone: SidebarZone, subtree: GridNode) => {
    const slot = state[zone];
    const open = subtree.visible && subtree.size > 0;
    for (const leaf of leaves(subtree)) {
      const { views, activeView } = leafView(leaf);
      for (const view of views) {
        if (view !== CENTER_HOST_ID && !slot.entries.includes(view)) slot.entries.push(view);
      }
      const leafOpen = open && leaf.visible && leaf.size > 0;
      if (leafOpen && slot.active === null && activeView && activeView !== CENTER_HOST_ID) {
        slot.active = activeView;
      }
    }
    if (open && !sized.has(zone)) {
      slot.size = subtree.size;
      sized.add(zone);
    }
  };

  // Walk down the branches that hold the center; everything beside the path is a zone.
  let node: GridNode = root;
  let orientation = rootOrientation;
  while (node.type === "branch") {
    const kids = children(node);
    const centerIndex = kids.findIndex(holdsCenter);
    if (centerIndex === -1) break;
    kids.forEach((kid, i) => {
      const zone = i === centerIndex ? null : zoneBeside(orientation, i < centerIndex);
      if (zone) take(zone, kid);
    });
    node = kids[centerIndex]!;
    orientation = flip(orientation);
  }
  // Panels sharing the center's own group were never zones; they are dropped.
  return state;
}
