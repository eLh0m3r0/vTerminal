import type { DropZone } from '@shared/layout';

/**
 * Which drop zone of a pane the pointer is over: the outer band (EDGE_FRACTION of the smaller
 * dimension, capped) on the closest side splits there; the rest is the centre (move into stack).
 */
export const EDGE_FRACTION = 0.28;
const MAX_EDGE_PX = 140;

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export function dropZoneAt(box: Box, x: number, y: number): DropZone {
  const rx = x - box.left;
  const ry = y - box.top;
  const band = Math.min(MAX_EDGE_PX, Math.min(box.width, box.height) * EDGE_FRACTION);
  const distances: [DropZone, number][] = [
    ['left', rx],
    ['right', box.width - rx],
    ['top', ry],
    ['bottom', box.height - ry],
  ];
  let best: [DropZone, number] = ['center', Number.POSITIVE_INFINITY];
  for (const entry of distances) if (entry[1] < best[1]) best = entry;
  return best[1] <= band ? best[0] : 'center';
}

/** Rectangle (relative to the pane) highlighted for a zone. */
export function zoneRect(zone: DropZone): {
  left: string;
  top: string;
  width: string;
  height: string;
} {
  switch (zone) {
    case 'left':
      return { left: '0', top: '0', width: '50%', height: '100%' };
    case 'right':
      return { left: '50%', top: '0', width: '50%', height: '100%' };
    case 'top':
      return { left: '0', top: '0', width: '100%', height: '50%' };
    case 'bottom':
      return { left: '0', top: '50%', width: '100%', height: '50%' };
    case 'center':
      return { left: '0', top: '0', width: '100%', height: '100%' };
  }
}
