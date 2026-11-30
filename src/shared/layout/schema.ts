/** Validation of persisted layouts (state.json). */
import { paneItemSchema } from '../items';
import * as v from '../schema';
import { normalize, validateLayout } from './tree';
import type { LayoutNode } from './types';

const MAX_CHILDREN = 1000;

export const layoutSchema: v.Schema<LayoutNode> = v.lazy(() =>
  v.tagged('type', {
    pane: v.object({
      type: v.literal('pane'),
      id: v.id(),
      items: v.array(paneItemSchema, { max: MAX_CHILDREN }),
      activeItemId: v.id(),
    }),
    split: v.object({
      type: v.literal('split'),
      id: v.id(),
      direction: v.oneOf(['row', 'column'] as const),
      children: v.array(layoutSchema, { max: MAX_CHILDREN }),
      sizes: v.array(v.number(), { max: MAX_CHILDREN }),
    }),
  }),
);

/**
 * Parses an untrusted layout: schema check, then {@link normalize} (repairs sizes, flattening,
 * empty panes, active items), then {@link validateLayout}. Null when it is unusable (malformed,
 * empty, or with duplicate ids).
 */
export function parseLayout(value: unknown): LayoutNode | null {
  const parsed = v.parse(layoutSchema, value);
  if (!parsed.ok) return null;
  const normalised = normalize(parsed.value);
  if (!normalised || validateLayout(normalised).length > 0) return null;
  return normalised;
}
