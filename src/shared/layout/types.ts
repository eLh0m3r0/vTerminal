import type { PaneItem } from '../items';

/** `row`: children laid out left → right. `column`: children laid out top → bottom. */
export type SplitDirection = 'row' | 'column';

export interface PaneNode {
  readonly type: 'pane';
  readonly id: string;
  /** Never empty: a pane whose last item is removed is removed itself. */
  readonly items: readonly PaneItem[];
  readonly activeItemId: string;
}

export interface SplitNode {
  readonly type: 'split';
  readonly id: string;
  readonly direction: SplitDirection;
  /** At least two children; no child is a split with the same direction (always flattened). */
  readonly children: readonly LayoutNode[];
  /** Fractions of the split's extent, one per child, each > 0, summing to 1. */
  readonly sizes: readonly number[];
}

export type LayoutNode = PaneNode | SplitNode;

/** Edge of a pane, used for splitting and for drop zones. */
export type Side = 'left' | 'right' | 'top' | 'bottom';
export type DropZone = Side | 'center';
export type FocusDirection = 'left' | 'right' | 'up' | 'down';

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Generates fresh unique ids for nodes created by layout operations. */
export type IdFactory = () => string;
