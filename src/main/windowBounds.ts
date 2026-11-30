import type { WindowState } from '@shared/state/schema';

/** Electron-free window geometry helpers (unit-testable without Electron). */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const MIN_WINDOW = { width: 720, height: 420 } as const;

/** A saved rectangle is reused only if most of it is on a currently connected display. */
export function visibleBounds(
  bounds: WindowState['bounds'],
  displays: readonly Rect[],
): Rect | null {
  if (!bounds) return null;
  const area = bounds.width * bounds.height;
  for (const display of displays) {
    const width =
      Math.min(bounds.x + bounds.width, display.x + display.width) - Math.max(bounds.x, display.x);
    const height =
      Math.min(bounds.y + bounds.height, display.y + display.height) -
      Math.max(bounds.y, display.y);
    if (width > 0 && height > 0 && width * height >= area * 0.5) {
      return {
        ...bounds,
        width: Math.max(bounds.width, MIN_WINDOW.width),
        height: Math.max(bounds.height, MIN_WINDOW.height),
      };
    }
  }
  return null;
}
