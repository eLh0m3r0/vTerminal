/** Geometry of a layout: pane rectangles and directional focus navigation. */
import { listPanes } from './tree';
import type { FocusDirection, LayoutNode, Rect } from './types';

const EPSILON = 1e-9;
export const UNIT_RECT: Rect = { x: 0, y: 0, width: 1, height: 1 };

/** Rectangle of every pane when the layout fills `bounds`. Children tile their parent exactly. */
export function computeRects(root: LayoutNode, bounds: Rect = UNIT_RECT): Map<string, Rect> {
  const rects = new Map<string, Rect>();
  const place = (node: LayoutNode, rect: Rect): void => {
    if (node.type === 'pane') {
      rects.set(node.id, rect);
      return;
    }
    const horizontal = node.direction === 'row';
    const start = horizontal ? rect.x : rect.y;
    const extent = horizontal ? rect.width : rect.height;
    const end = start + extent;
    let offset = start;
    node.children.forEach((child, index) => {
      const last = index === node.children.length - 1;
      const length = last ? end - offset : extent * (node.sizes[index] ?? 0);
      place(
        child,
        horizontal
          ? { x: offset, y: rect.y, width: length, height: rect.height }
          : { x: rect.x, y: offset, width: rect.width, height: length },
      );
      offset += length;
    });
  };
  place(root, bounds);
  return rects;
}

interface Candidate {
  readonly id: string;
  readonly gap: number;
  readonly overlap: number;
  readonly centreDistance: number;
}

function better(a: Candidate, b: Candidate): boolean {
  if (Math.abs(a.gap - b.gap) > EPSILON) return a.gap < b.gap;
  if (Math.abs(a.overlap - b.overlap) > EPSILON) return a.overlap > b.overlap;
  if (Math.abs(a.centreDistance - b.centreDistance) > EPSILON) {
    return a.centreDistance < b.centreDistance;
  }
  return false;
}

/**
 * The pane to focus when moving from `paneId` in `direction` (⌥⌘ + arrow): among panes entirely
 * on that side whose perpendicular extent overlaps the current pane, the nearest one; ties go to
 * the largest overlap, then the closest centre, then document order. Null at the layout edge.
 */
export function focusNeighbour(
  root: LayoutNode,
  paneId: string,
  direction: FocusDirection,
): string | null {
  const rects = computeRects(root);
  const current = rects.get(paneId);
  if (!current) return null;
  const horizontal = direction === 'left' || direction === 'right';

  let best: Candidate | null = null;
  for (const pane of listPanes(root)) {
    if (pane.id === paneId) continue;
    const rect = rects.get(pane.id);
    if (!rect) continue;

    let gap: number;
    switch (direction) {
      case 'right':
        gap = rect.x - (current.x + current.width);
        break;
      case 'left':
        gap = current.x - (rect.x + rect.width);
        break;
      case 'down':
        gap = rect.y - (current.y + current.height);
        break;
      case 'up':
        gap = current.y - (rect.y + rect.height);
        break;
    }
    if (gap < -EPSILON) continue;

    const [aStart, aLength, bStart, bLength] = horizontal
      ? [current.y, current.height, rect.y, rect.height]
      : [current.x, current.width, rect.x, rect.width];
    const overlap = Math.min(aStart + aLength, bStart + bLength) - Math.max(aStart, bStart);
    if (overlap <= EPSILON) continue;

    const centreDistance = Math.abs(aStart + aLength / 2 - (bStart + bLength / 2));
    const candidate: Candidate = { id: pane.id, gap: Math.max(gap, 0), overlap, centreDistance };
    if (!best || better(candidate, best)) best = candidate;
  }
  return best?.id ?? null;
}

/** Smallest extent (px) a node can take along `axis` when every pane keeps `paneMin` px. */
export function minExtent(
  node: LayoutNode,
  axis: 'width' | 'height',
  paneMin: number,
  divider: number,
): number {
  if (node.type === 'pane') return paneMin;
  const along = (node.direction === 'row') === (axis === 'width');
  const extents = node.children.map((child) => minExtent(child, axis, paneMin, divider));
  return along
    ? extents.reduce((sum, extent) => sum + extent, 0) + divider * (extents.length - 1)
    : Math.max(...extents);
}
