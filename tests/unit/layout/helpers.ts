import type { PaneItem } from '@shared/items';
import type { IdFactory, LayoutNode, PaneNode, SplitNode } from '@shared/layout';

export function term(id: string): PaneItem {
  return { id, type: 'terminal', props: { sessionId: `s-${id}`, cwd: '/tmp' } };
}

export function editor(id: string, path = '/tmp/file.txt'): PaneItem {
  return { id, type: 'editor', props: { path, preview: false } };
}

/** Pane with terminal items; the first item is active unless `active` is given. */
export function pane(id: string, itemIds: readonly string[], active?: string): PaneNode {
  const items = itemIds.map(term);
  return { type: 'pane', id, items, activeItemId: active ?? items[0]?.id ?? '' };
}

function split(
  direction: 'row' | 'column',
  id: string,
  children: readonly LayoutNode[],
  sizes?: readonly number[],
): SplitNode {
  return {
    type: 'split',
    id,
    direction,
    children,
    sizes: sizes ?? children.map(() => 1 / children.length),
  };
}

export const row = (id: string, children: readonly LayoutNode[], sizes?: readonly number[]) =>
  split('row', id, children, sizes);
export const col = (id: string, children: readonly LayoutNode[], sizes?: readonly number[]) =>
  split('column', id, children, sizes);

export function ids(prefix = 'n'): IdFactory {
  let next = 0;
  return () => `${prefix}${++next}`;
}

/** Compact structural description used for readable assertions. */
export function shape(node: LayoutNode | null): string {
  if (!node) return 'null';
  if (node.type === 'pane') {
    return `${node.id}[${node.items.map((i) => (i.id === node.activeItemId ? `*${i.id}` : i.id)).join(',')}]`;
  }
  const tag = node.direction === 'row' ? 'R' : 'C';
  return `${tag}(${node.children.map(shape).join(' ')})`;
}

export function sizesOf(node: LayoutNode | null): number[] {
  if (!node || node.type === 'pane') return [];
  return [...node.sizes];
}
