/**
 * A picture of how a worktree's groups are arranged, for `loxel tabs --json`: rows of group ids, as
 * in CSS `grid-template-areas`. Splits nest, but every group is a rectangle, so any arrangement fits
 * one grid whose lines are all the groups' edges.
 */

/** A dockview grid node; `size` is its share of its parent, along the way the parent splits. */
export interface SplitNode {
  size?: number;
  /** The nodes of a split, or one group. */
  data: SplitNode[] | { id: string };
}

export interface LayoutMap {
  /** One string per row, top to bottom, with a group id per column. */
  layout: string[];
  /** Each column's width and each row's height, as percentages. */
  columns: string[];
  rows: string[];
}

interface Rect {
  id: string;
  x: [start: number, end: number];
  y: [start: number, end: number];
}

/** Edges closer than this share of the area are one: splits dragged into line rarely match exactly. */
const SAME_EDGE = 0.005;

const FULL: Pick<Rect, "x" | "y"> = { x: [0, 1], y: [0, 1] };

function groupRects(node: SplitNode, sideBySide: boolean, area = FULL): Rect[] {
  const { data } = node;
  if (!Array.isArray(data)) return [{ id: data.id, ...area }];
  const total = data.reduce((sum, child) => sum + (child.size ?? 0), 0);
  const axis = sideBySide ? "x" : "y";
  const [start, end] = area[axis];
  let at = start;
  return data.flatMap((child) => {
    // A layout saved before it was ever measured has no sizes: its parts count as equal.
    const share = total > 0 ? (child.size ?? 0) / total : 1 / data.length;
    const from = at;
    at += share * (end - start);
    // Splits alternate: the parts of a side by side split are stacked in turn.
    return groupRects(child, !sideBySide, { ...area, [axis]: [from, at] });
  });
}

/** The grid lines through `edges`, in order. */
function gridLines(edges: number[]): number[] {
  const lines: number[] = [];
  for (const edge of edges.toSorted((a, b) => a - b)) {
    if (lines.length === 0 || edge - lines.at(-1)! > SAME_EDGE) lines.push(edge);
  }
  return lines;
}

/** Each pair of neighbouring lines: its middle, and its size as a percentage. */
function tracks(lines: number[]): { middle: number; size: string }[] {
  return lines.slice(1).map((end, i) => {
    const start = lines[i]!;
    return { middle: (start + end) / 2, size: `${Math.round((end - start) * 100)}%` };
  });
}

/** Map the groups under `root`, whose parts are side by side or stacked; `idOf` names a group. */
export function layoutMap(
  root: SplitNode,
  sideBySide: boolean,
  idOf: (id: string) => string,
): LayoutMap {
  const rects = groupRects(root, sideBySide);
  const columns = tracks(gridLines(rects.flatMap((rect) => rect.x)));
  const rows = tracks(gridLines(rects.flatMap((rect) => rect.y)));
  const covers = ([start, end]: [number, number], at: number) => start <= at && at < end;
  const groupAt = (x: number, y: number) =>
    rects.find((rect) => covers(rect.x, x) && covers(rect.y, y));
  return {
    layout: rows.map((row) =>
      columns
        .flatMap((column) => {
          const rect = groupAt(column.middle, row.middle);
          return rect ? [idOf(rect.id)] : [];
        })
        .join(" "),
    ),
    columns: columns.map((column) => column.size),
    rows: rows.map((row) => row.size),
  };
}
