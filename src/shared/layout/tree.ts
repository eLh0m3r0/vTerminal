/**
 * Pure operations on the n-ary split layout tree (SPEC §3.1, §3.3).
 *
 * Every function treats its input as immutable and returns a new tree; when an operation has no
 * effect it returns the very same reference, so callers can cheaply detect no-ops. Every mutating
 * operation returns a normalised tree (see {@link normalize} and {@link validateLayout}).
 */
import type { PaneItem } from '../items';
import type {
  DropZone,
  FocusDirection,
  IdFactory,
  LayoutNode,
  PaneNode,
  Side,
  SplitDirection,
  SplitNode,
} from './types';

/** Tolerance for "sizes sum to 1". */
export const SIZE_EPSILON = 1e-9;

export interface ItemLocation {
  readonly pane: PaneNode;
  readonly item: PaneItem;
}

export interface ParentLocation {
  readonly split: SplitNode;
  readonly index: number;
}

export interface DropTarget {
  readonly paneId: string;
  readonly zone: DropZone;
  /** Insertion position in the target's item stack (centre drops only), 0..items.length. */
  readonly index?: number;
}

export interface PaneDropTarget {
  readonly paneId: string;
  readonly zone: DropZone;
}

// ---------------------------------------------------------------------------------------------
// Construction and queries

export function createPane(id: string, item: PaneItem): PaneNode {
  return { type: 'pane', id, items: [item], activeItemId: item.id };
}

/** A fresh layout consisting of one pane holding one item. */
export function createLayout(paneId: string, item: PaneItem): LayoutNode {
  return createPane(paneId, item);
}

/** All panes in document order (depth-first, children left → right / top → bottom). */
export function listPanes(root: LayoutNode): PaneNode[] {
  const out: PaneNode[] = [];
  const walk = (node: LayoutNode): void => {
    if (node.type === 'pane') out.push(node);
    else node.children.forEach(walk);
  };
  walk(root);
  return out;
}

export function paneIds(root: LayoutNode): string[] {
  return listPanes(root).map((pane) => pane.id);
}

export function allItems(root: LayoutNode): PaneItem[] {
  return listPanes(root).flatMap((pane) => pane.items);
}

export function findPane(root: LayoutNode, paneId: string): PaneNode | null {
  return listPanes(root).find((pane) => pane.id === paneId) ?? null;
}

export function findItem(root: LayoutNode, itemId: string): ItemLocation | null {
  for (const pane of listPanes(root)) {
    const item = pane.items.find((candidate) => candidate.id === itemId);
    if (item) return { pane, item };
  }
  return null;
}

export function findParentSplit(root: LayoutNode, nodeId: string): ParentLocation | null {
  if (root.type === 'pane') return null;
  const index = root.children.findIndex((child) => child.id === nodeId);
  if (index >= 0) return { split: root, index };
  for (const child of root.children) {
    const found = findParentSplit(child, nodeId);
    if (found) return found;
  }
  return null;
}

function findSplit(root: LayoutNode, splitId: string): SplitNode | null {
  if (root.type === 'pane') return null;
  if (root.id === splitId) return root;
  for (const child of root.children) {
    const found = findSplit(child, splitId);
    if (found) return found;
  }
  return null;
}

/** Every id used by splits, panes and items. */
function collectIds(root: LayoutNode): Set<string> {
  const ids = new Set<string>();
  const walk = (node: LayoutNode): void => {
    ids.add(node.id);
    if (node.type === 'pane') node.items.forEach((item) => ids.add(item.id));
    else node.children.forEach(walk);
  };
  walk(root);
  return ids;
}

function assertFreshIds(root: LayoutNode, ids: readonly string[]): void {
  const used = collectIds(root);
  for (const id of ids) {
    if (used.has(id)) throw new Error(`layout id "${id}" is already in use`);
  }
}

// ---------------------------------------------------------------------------------------------
// Normalisation and validation

function sizesAreUsable(sizes: readonly number[], count: number): boolean {
  return sizes.length === count && sizes.every((size) => Number.isFinite(size) && size > 0);
}

function normaliseSum(sizes: readonly number[]): readonly number[] {
  const sum = sizes.reduce((total, size) => total + size, 0);
  if (Math.abs(sum - 1) <= 1e-12) return sizes;
  return sizes.map((size) => size / sum);
}

function sameArray<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function normalizePane(pane: PaneNode): PaneNode | null {
  const first = pane.items[0];
  if (!first) return null;
  if (pane.items.some((item) => item.id === pane.activeItemId)) return pane;
  return { ...pane, activeItemId: first.id };
}

function normalizeSplit(split: SplitNode): LayoutNode | null {
  const count = split.children.length;
  const inputSizes = sizesAreUsable(split.sizes, count)
    ? split.sizes
    : split.children.map(() => 1 / count);

  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  split.children.forEach((rawChild, index) => {
    const child = normalize(rawChild);
    const share = inputSizes[index] ?? 0;
    if (!child) return;
    if (child.type === 'split' && child.direction === split.direction) {
      child.children.forEach((grandChild, gIndex) => {
        children.push(grandChild);
        sizes.push(share * (child.sizes[gIndex] ?? 0));
      });
    } else {
      children.push(child);
      sizes.push(share);
    }
  });

  if (children.length === 0) return null;
  if (children.length === 1) return children[0] ?? null;
  const finalSizes = normaliseSum(sizes);
  if (sameArray(children, split.children) && sameArray(finalSizes, split.sizes)) return split;
  return { ...split, children, sizes: finalSizes };
}

/**
 * Restores every invariant: no empty or single-child splits, no same-direction nesting
 * (flattened, child sizes scaled by the parent's share), sizes positive and summing to 1, no
 * empty panes, valid active items. Returns null for an empty tree and the same reference when
 * the tree already was normal.
 */
export function normalize(node: LayoutNode): LayoutNode | null {
  return node.type === 'pane' ? normalizePane(node) : normalizeSplit(node);
}

/** Lists every invariant violation; an empty array means the layout is valid. */
export function validateLayout(node: LayoutNode): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  const claim = (id: string, what: string): void => {
    if (seen.has(id)) problems.push(`duplicate id "${id}" (${what})`);
    seen.add(id);
  };
  const walk = (current: LayoutNode): void => {
    if (current.type === 'pane') {
      claim(current.id, 'pane');
      if (current.items.length === 0) problems.push(`pane ${current.id}: has no items`);
      current.items.forEach((item) => claim(item.id, `item of pane ${current.id}`));
      if (!current.items.some((item) => item.id === current.activeItemId)) {
        problems.push(
          `pane ${current.id}: active item "${current.activeItemId}" is not in the pane`,
        );
      }
      return;
    }
    claim(current.id, 'split');
    const { children, sizes } = current;
    if (children.length === 0) problems.push(`split ${current.id}: is empty`);
    if (children.length === 1) problems.push(`split ${current.id}: has a single child`);
    if (sizes.length !== children.length) {
      problems.push(`split ${current.id}: ${sizes.length} sizes for ${children.length} children`);
    }
    if (sizes.some((size) => !Number.isFinite(size) || size <= 0)) {
      problems.push(`split ${current.id}: sizes must be positive finite numbers`);
    }
    const sum = sizes.reduce((total, size) => total + size, 0);
    if (Math.abs(sum - 1) > SIZE_EPSILON) problems.push(`split ${current.id}: sizes sum to ${sum}`);
    for (const child of children) {
      if (child.type === 'split' && child.direction === current.direction) {
        problems.push(`split ${current.id}: nested split ${child.id} has the same direction`);
      }
      walk(child);
    }
  };
  walk(node);
  return problems;
}

// ---------------------------------------------------------------------------------------------
// Structural helpers

/**
 * Replaces the node with `targetId` by `fn(node)`; a null result drops the node (and its size).
 * Not normalised. Returns the same reference when the target was not found.
 */
function rebuild(
  node: LayoutNode,
  targetId: string,
  fn: (node: LayoutNode) => LayoutNode | null,
): LayoutNode | null {
  if (node.id === targetId) return fn(node);
  if (node.type === 'pane') return node;
  let changed = false;
  const children: LayoutNode[] = [];
  const sizes: number[] = [];
  for (const [index, child] of node.children.entries()) {
    const next = rebuild(child, targetId, fn);
    if (next !== child) changed = true;
    if (next) {
      children.push(next);
      sizes.push(node.sizes[index] ?? 0);
    }
  }
  return changed ? { ...node, children, sizes } : node;
}

function rebuildPane(
  root: LayoutNode,
  paneId: string,
  fn: (pane: PaneNode) => LayoutNode | null,
): LayoutNode | null {
  const next = rebuild(root, paneId, (node) => (node.type === 'pane' ? fn(node) : node));
  return next === root ? root : next && normalize(next);
}

function sideDirection(side: Side): SplitDirection {
  return side === 'left' || side === 'right' ? 'row' : 'column';
}

function sideIsAfter(side: Side): boolean {
  return side === 'right' || side === 'bottom';
}

// ---------------------------------------------------------------------------------------------
// Splitting and removal

/**
 * Splits `targetPaneId`, placing `newPane` on `side` of it. Joins an existing parent split of the
 * same direction (the target's share is halved between the two) instead of nesting.
 */
export function splitPane(
  root: LayoutNode,
  targetPaneId: string,
  side: Side,
  newPane: PaneNode,
  newId: IdFactory,
): LayoutNode {
  if (!findPane(root, targetPaneId)) return root;
  assertFreshIds(root, [newPane.id, ...newPane.items.map((item) => item.id)]);
  const direction = sideDirection(side);
  const after = sideIsAfter(side);
  const parent = findParentSplit(root, targetPaneId);

  if (parent && parent.split.direction === direction) {
    const { split, index } = parent;
    const share = (split.sizes[index] ?? 0) / 2;
    const at = after ? index + 1 : index;
    const children = [...split.children];
    children.splice(at, 0, newPane);
    const sizes = [...split.sizes];
    sizes.splice(index, 1, share, share);
    const next = rebuild(root, split.id, () => ({ ...split, children, sizes }));
    return (next && normalize(next)) ?? root;
  }

  const next = rebuild(root, targetPaneId, (target) => ({
    type: 'split',
    id: newId(),
    direction,
    children: after ? [target, newPane] : [newPane, target],
    sizes: [0.5, 0.5],
  }));
  return (next && normalize(next)) ?? root;
}

/** Removes a pane; its share goes proportionally to its siblings. Null when nothing is left. */
export function removePane(root: LayoutNode, paneId: string): LayoutNode | null {
  return rebuildPane(root, paneId, () => null);
}

// ---------------------------------------------------------------------------------------------
// Items

export interface AddItemOptions {
  readonly index?: number;
  readonly activate?: boolean;
}

function clampIndex(index: number | undefined, length: number): number {
  if (index === undefined || !Number.isFinite(index)) return length;
  return Math.min(Math.max(Math.trunc(index), 0), length);
}

export function addItem(
  root: LayoutNode,
  paneId: string,
  item: PaneItem,
  options: AddItemOptions = {},
): LayoutNode {
  if (!findPane(root, paneId)) return root;
  assertFreshIds(root, [item.id]);
  const { activate = true } = options;
  return (
    rebuildPane(root, paneId, (pane) => {
      const items = [...pane.items];
      items.splice(clampIndex(options.index, items.length), 0, item);
      return { ...pane, items, activeItemId: activate ? item.id : pane.activeItemId };
    }) ?? root
  );
}

export function setActiveItem(root: LayoutNode, paneId: string, itemId: string): LayoutNode {
  const pane = findPane(root, paneId);
  if (!pane || pane.activeItemId === itemId || !pane.items.some((item) => item.id === itemId)) {
    return root;
  }
  return rebuildPane(root, paneId, (p) => ({ ...p, activeItemId: itemId })) ?? root;
}

/** Updates an item's props in place. The updater must keep the item's id and type. */
export function updateItem(
  root: LayoutNode,
  itemId: string,
  updater: (item: PaneItem) => PaneItem,
): LayoutNode {
  const found = findItem(root, itemId);
  if (!found) return root;
  const updated = updater(found.item);
  if (updated === found.item) return root;
  if (updated.id !== found.item.id || updated.type !== found.item.type) {
    throw new Error('updateItem must keep the item id and type');
  }
  return (
    rebuildPane(root, found.pane.id, (pane) => ({
      ...pane,
      items: pane.items.map((item) => (item.id === itemId ? updated : item)),
    })) ?? root
  );
}

/** Swaps an item for another one (e.g. a preview item replaced by the next preview). */
export function replaceItem(root: LayoutNode, itemId: string, newItem: PaneItem): LayoutNode {
  const found = findItem(root, itemId);
  if (!found) return root;
  if (newItem.id !== itemId) assertFreshIds(root, [newItem.id]);
  return (
    rebuildPane(root, found.pane.id, (pane) => ({
      ...pane,
      items: pane.items.map((item) => (item.id === itemId ? newItem : item)),
      activeItemId: pane.activeItemId === itemId ? newItem.id : pane.activeItemId,
    })) ?? root
  );
}

/**
 * Removes an item. A removed active item hands focus to the item now at its index (else the
 * previous one); an emptied pane is removed. Null when the tree becomes empty.
 */
export function removeItem(root: LayoutNode, itemId: string): LayoutNode | null {
  const found = findItem(root, itemId);
  if (!found) return root;
  return rebuildPane(root, found.pane.id, (pane) => {
    const index = pane.items.findIndex((item) => item.id === itemId);
    const items = pane.items.filter((item) => item.id !== itemId);
    const first = items[0];
    if (!first) return null;
    const activeItemId =
      pane.activeItemId === itemId
        ? (items[Math.min(index, items.length - 1)] ?? first).id
        : pane.activeItemId;
    return { ...pane, items, activeItemId };
  });
}

// ---------------------------------------------------------------------------------------------
// Drag and drop

/**
 * Moves an item onto a drop target: `center` puts it into the target's stack (at `index`, or
 * last) and activates it; an edge splits the target with a new pane holding the item.
 */
export function moveItem(
  root: LayoutNode,
  itemId: string,
  target: DropTarget,
  newId: IdFactory,
): LayoutNode {
  const found = findItem(root, itemId);
  if (!found || !findPane(root, target.paneId)) return root;
  const source = found.pane;
  const samePane = source.id === target.paneId;

  if (target.zone === 'center') {
    if (samePane) {
      const from = source.items.findIndex((item) => item.id === itemId);
      const insertAt = clampIndex(target.index, source.items.length);
      const to = insertAt > from ? insertAt - 1 : insertAt;
      if (target.index === undefined || to === from) return root;
      return (
        rebuildPane(root, source.id, (pane) => {
          const items = pane.items.filter((item) => item.id !== itemId);
          items.splice(to, 0, found.item);
          return { ...pane, items, activeItemId: itemId };
        }) ?? root
      );
    }
    const without = removeItem(root, itemId);
    if (!without) return root;
    return (
      rebuildPane(without, target.paneId, (pane) => {
        const items = [...pane.items];
        items.splice(clampIndex(target.index, items.length), 0, found.item);
        return { ...pane, items, activeItemId: itemId };
      }) ?? root
    );
  }

  if (samePane && source.items.length === 1) return root;
  const without = removeItem(root, itemId);
  if (!without) return root;
  return splitPane(without, target.paneId, target.zone, createPane(newId(), found.item), newId);
}

/**
 * Moves a whole pane: `center` merges its items into the target (the moved pane's active item
 * becomes active), an edge re-inserts the pane (same id) at that side of the target.
 */
export function movePane(
  root: LayoutNode,
  paneId: string,
  target: PaneDropTarget,
  newId: IdFactory,
): LayoutNode {
  const source = findPane(root, paneId);
  if (!source || paneId === target.paneId || !findPane(root, target.paneId)) return root;
  const without = removePane(root, paneId);
  if (!without) return root;
  if (target.zone === 'center') {
    return (
      rebuildPane(without, target.paneId, (pane) => ({
        ...pane,
        items: [...pane.items, ...source.items],
        activeItemId: source.activeItemId,
      })) ?? root
    );
  }
  return splitPane(without, target.paneId, target.zone, source, newId);
}

// ---------------------------------------------------------------------------------------------
// Resizing

function withSplitSizes(root: LayoutNode, split: SplitNode, sizes: readonly number[]): LayoutNode {
  const next = rebuild(root, split.id, () => ({ ...split, sizes }));
  return (next && normalize(next)) ?? root;
}

/**
 * Moves divider `dividerIndex` (between children i and i+1) of a split by `delta` (fraction of
 * the split), clamped so both neighbours keep at least `minFraction`.
 */
export function resizeDivider(
  root: LayoutNode,
  splitId: string,
  dividerIndex: number,
  delta: number,
  minFraction: number,
): LayoutNode {
  const split = findSplit(root, splitId);
  if (!split || !Number.isFinite(delta)) return root;
  const a = split.sizes[dividerIndex];
  const b = split.sizes[dividerIndex + 1];
  if (a === undefined || b === undefined) return root;
  const total = a + b;
  const min = Math.max(minFraction, 0);
  if (total < 2 * min) return root;
  const nextA = Math.min(Math.max(a + delta, min), total - min);
  if (nextA === a || nextA <= 0 || total - nextA <= 0) return root;
  const sizes = [...split.sizes];
  sizes[dividerIndex] = nextA;
  sizes[dividerIndex + 1] = total - nextA;
  return withSplitSizes(root, split, sizes);
}

/** Sets all sizes of a split; ignored unless one positive finite size per child is given. */
export function setSplitSizes(
  root: LayoutNode,
  splitId: string,
  sizes: readonly number[],
): LayoutNode {
  const split = findSplit(root, splitId);
  if (!split || !sizesAreUsable(sizes, split.children.length)) return root;
  const normalised = normaliseSum(sizes);
  if (sameArray(normalised, split.sizes)) return root;
  return withSplitSizes(root, split, normalised);
}

/** Gives every child of a split the same size (double-click on a divider). */
export function equalize(root: LayoutNode, splitId: string): LayoutNode {
  const split = findSplit(root, splitId);
  if (!split) return root;
  const share = 1 / split.children.length;
  if (split.sizes.every((size) => Math.abs(size - share) <= 1e-12)) return root;
  return withSplitSizes(
    root,
    split,
    split.children.map(() => share),
  );
}

/** Ancestors of a node, nearest first, with the index of the branch leading to the node. */
function ancestors(root: LayoutNode, nodeId: string): ParentLocation[] {
  const chain: ParentLocation[] = [];
  let current = nodeId;
  for (;;) {
    const parent = findParentSplit(root, current);
    if (!parent) return chain;
    chain.push(parent);
    current = parent.split.id;
  }
}

/**
 * Keyboard resize (⌃⌘ + arrow): moves the nearest divider on the arrow's side of the pane in
 * the arrow's direction (the pane grows); at the outer edge it moves the divider on the opposite
 * side instead (the pane shrinks). `amount` is a fraction of the affected split.
 */
export function resizePane(
  root: LayoutNode,
  paneId: string,
  direction: FocusDirection,
  amount: number,
  minFraction: number,
): LayoutNode {
  if (!findPane(root, paneId)) return root;
  const orientation: SplitDirection =
    direction === 'left' || direction === 'right' ? 'row' : 'column';
  const forward = direction === 'right' || direction === 'down';
  const chain = ancestors(root, paneId).filter((entry) => entry.split.direction === orientation);
  const delta = forward ? amount : -amount;

  const sameSide = chain.find(({ split, index }) =>
    forward ? index < split.children.length - 1 : index > 0,
  );
  if (sameSide) {
    const divider = forward ? sameSide.index : sameSide.index - 1;
    return resizeDivider(root, sameSide.split.id, divider, delta, minFraction);
  }
  const otherSide = chain.find(({ split, index }) =>
    forward ? index > 0 : index < split.children.length - 1,
  );
  if (!otherSide) return root;
  const divider = forward ? otherSide.index - 1 : otherSide.index;
  return resizeDivider(root, otherSide.split.id, divider, delta, minFraction);
}
