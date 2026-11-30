import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  addItem,
  allItems,
  computeRects,
  createLayout,
  createPane,
  equalize,
  focusNeighbour,
  listPanes,
  moveItem,
  movePane,
  normalize,
  paneIds,
  parseLayout,
  removeItem,
  removePane,
  resizeDivider,
  resizePane,
  splitPane,
  validateLayout,
  type DropZone,
  type FocusDirection,
  type LayoutNode,
  type Side,
  type SplitNode,
} from '@shared/layout';
import { term } from './helpers';

const SEED = 20_261_129;
const MIN = 0.05;

type Op =
  | { readonly kind: 'split'; readonly pane: number; readonly side: Side }
  | { readonly kind: 'addItem'; readonly pane: number; readonly index: number }
  | { readonly kind: 'removeItem'; readonly item: number }
  | { readonly kind: 'removePane'; readonly pane: number }
  | {
      readonly kind: 'moveItem';
      readonly item: number;
      readonly pane: number;
      readonly zone: DropZone;
      readonly index: number;
    }
  | {
      readonly kind: 'movePane';
      readonly pane: number;
      readonly target: number;
      readonly zone: DropZone;
    }
  | {
      readonly kind: 'resizeDivider';
      readonly split: number;
      readonly divider: number;
      readonly delta: number;
    }
  | { readonly kind: 'equalize'; readonly split: number }
  | {
      readonly kind: 'resizePane';
      readonly pane: number;
      readonly direction: FocusDirection;
      readonly amount: number;
    };

const side = fc.constantFrom<Side>('left', 'right', 'top', 'bottom');
const zone = fc.constantFrom<DropZone>('center', 'left', 'right', 'top', 'bottom');
const direction = fc.constantFrom<FocusDirection>('left', 'right', 'up', 'down');
const n = fc.nat({ max: 64 });

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('split' as const), pane: n, side }),
  fc.record({ kind: fc.constant('addItem' as const), pane: n, index: n }),
  fc.record({ kind: fc.constant('removeItem' as const), item: n }),
  fc.record({ kind: fc.constant('removePane' as const), pane: n }),
  fc.record({ kind: fc.constant('moveItem' as const), item: n, pane: n, zone, index: n }),
  fc.record({ kind: fc.constant('movePane' as const), pane: n, target: n, zone }),
  fc.record({
    kind: fc.constant('resizeDivider' as const),
    split: n,
    divider: n,
    delta: fc.double({ min: -0.6, max: 0.6, noNaN: true }),
  }),
  fc.record({ kind: fc.constant('equalize' as const), split: n }),
  fc.record({
    kind: fc.constant('resizePane' as const),
    pane: n,
    direction,
    amount: fc.double({ min: 0, max: 0.3, noNaN: true }),
  }),
);

function splits(root: LayoutNode): SplitNode[] {
  if (root.type === 'pane') return [];
  return [root, ...root.children.flatMap(splits)];
}

function pick<T>(list: readonly T[], index: number): T {
  const value = list[index % list.length];
  if (value === undefined) throw new Error('pick from empty list');
  return value;
}

function itemIds(root: LayoutNode): string[] {
  return allItems(root)
    .map((item) => item.id)
    .sort();
}

function shapeKey(root: LayoutNode): string {
  return JSON.stringify(
    listPanes(root).map((p) => [p.id, p.items.map((i) => i.id), p.activeItemId]),
  );
}

function checkInvariants(root: LayoutNode): void {
  expect(validateLayout(root)).toEqual([]);
  expect(normalize(root)).toBe(root);

  const rects = computeRects(root);
  const panes = paneIds(root);
  expect(rects.size).toBe(panes.length);
  const list = panes.map((id) => rects.get(id));
  let area = 0;
  for (const rect of list) {
    expect(rect).toBeDefined();
    if (!rect) continue;
    expect(rect.width).toBeGreaterThan(0);
    expect(rect.height).toBeGreaterThan(0);
    expect(rect.x).toBeGreaterThanOrEqual(-1e-9);
    expect(rect.y).toBeGreaterThanOrEqual(-1e-9);
    expect(rect.x + rect.width).toBeLessThanOrEqual(1 + 1e-9);
    expect(rect.y + rect.height).toBeLessThanOrEqual(1 + 1e-9);
    area += rect.width * rect.height;
  }
  expect(area).toBeCloseTo(1, 9);
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i];
      const b = list[j];
      if (!a || !b) continue;
      const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(w <= 1e-9 || h <= 1e-9).toBe(true);
    }
  }

  for (const id of panes) {
    for (const dir of ['left', 'right', 'up', 'down'] as const) {
      const next = focusNeighbour(root, id, dir);
      if (next === null) continue;
      expect(next).not.toBe(id);
      const from = rects.get(id);
      const to = rects.get(next);
      if (!from || !to) throw new Error('missing rect');
      if (dir === 'right') expect(to.x).toBeGreaterThanOrEqual(from.x + from.width - 1e-9);
      if (dir === 'left') expect(to.x + to.width).toBeLessThanOrEqual(from.x + 1e-9);
      if (dir === 'down') expect(to.y).toBeGreaterThanOrEqual(from.y + from.height - 1e-9);
      if (dir === 'up') expect(to.y + to.height).toBeLessThanOrEqual(from.y + 1e-9);
    }
  }

  expect(parseLayout(JSON.parse(JSON.stringify(root)) as unknown)).toEqual(root);
}

function run(ops: readonly Op[]): void {
  let counter = 0;
  const newId = (): string => `x${++counter}`;
  const fresh = (): LayoutNode => createLayout(newId(), term(newId()));
  let root = fresh();
  checkInvariants(root);

  for (const step of ops) {
    const panes = listPanes(root);
    const items = allItems(root);
    const before = itemIds(root);
    let next: LayoutNode | null;
    let expected: string[] | null = before;
    let structural = true;

    switch (step.kind) {
      case 'split': {
        const itemId = newId();
        next = splitPane(
          root,
          pick(panes, step.pane).id,
          step.side,
          createPane(newId(), term(itemId)),
          newId,
        );
        expected = [...before, itemId].sort();
        break;
      }
      case 'addItem': {
        const itemId = newId();
        next = addItem(root, pick(panes, step.pane).id, term(itemId), { index: step.index });
        expected = [...before, itemId].sort();
        break;
      }
      case 'removeItem': {
        const itemId = pick(items, step.item).id;
        next = removeItem(root, itemId);
        expected = before.filter((id) => id !== itemId);
        break;
      }
      case 'removePane': {
        const target = pick(panes, step.pane);
        next = removePane(root, target.id);
        const gone = new Set(target.items.map((item) => item.id));
        expected = before.filter((id) => !gone.has(id));
        break;
      }
      case 'moveItem':
        next = moveItem(
          root,
          pick(items, step.item).id,
          { paneId: pick(panes, step.pane).id, zone: step.zone, index: step.index },
          newId,
        );
        break;
      case 'movePane':
        next = movePane(
          root,
          pick(panes, step.pane).id,
          { paneId: pick(panes, step.target).id, zone: step.zone },
          newId,
        );
        break;
      case 'resizeDivider': {
        const all = splits(root);
        next =
          all.length === 0
            ? root
            : resizeDivider(root, pick(all, step.split).id, step.divider % 4, step.delta, MIN);
        structural = false;
        break;
      }
      case 'equalize': {
        const all = splits(root);
        next = all.length === 0 ? root : equalize(root, pick(all, step.split).id);
        structural = false;
        break;
      }
      case 'resizePane':
        next = resizePane(root, pick(panes, step.pane).id, step.direction, step.amount, MIN);
        structural = false;
        break;
    }

    if (next === null) {
      expect(expected).toEqual([]);
      root = fresh();
      checkInvariants(root);
      continue;
    }
    if (!structural) expect(shapeKey(next)).toBe(shapeKey(root));
    expect(itemIds(next)).toEqual(expected);
    checkInvariants(next);
    root = next;
  }
}

describe('layout properties', () => {
  it('random operation sequences preserve all invariants', () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 40 }), (ops) => {
        run(ops);
      }),
      { seed: SEED, numRuns: 400 },
    );
  });

  it('moves never lose or duplicate items and keep ids unique', () => {
    const moveOps = fc.array(
      fc.oneof(
        fc.record({ kind: fc.constant('split' as const), pane: n, side }),
        fc.record({ kind: fc.constant('moveItem' as const), item: n, pane: n, zone, index: n }),
        fc.record({ kind: fc.constant('movePane' as const), pane: n, target: n, zone }),
      ),
      { minLength: 1, maxLength: 60 },
    );
    fc.assert(
      fc.property(moveOps, (ops) => {
        run(ops);
      }),
      { seed: SEED + 1, numRuns: 300 },
    );
  });

  it('resizes keep sizes within bounds and never change structure', () => {
    const resizeOps = fc.array(
      fc.oneof(
        fc.record({ kind: fc.constant('split' as const), pane: n, side }),
        fc.record({
          kind: fc.constant('resizeDivider' as const),
          split: n,
          divider: n,
          delta: fc.double({ min: -1, max: 1, noNaN: true }),
        }),
        fc.record({
          kind: fc.constant('resizePane' as const),
          pane: n,
          direction,
          amount: fc.double({ min: 0, max: 1, noNaN: true }),
        }),
      ),
      { minLength: 1, maxLength: 40 },
    );
    fc.assert(
      fc.property(resizeOps, (ops) => {
        run(ops);
      }),
      { seed: SEED + 2, numRuns: 300 },
    );
  });
});
