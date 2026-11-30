/**
 * Item types that no longer exist, dropped from a state document before it is validated — not a
 * repair (nothing was wrong with the file), so no backup copy and no notice.
 *
 * - `settings`: Settings were a tab item until they became an app-level sheet (redesign, see
 *   docs/DESIGN.md). Dropping one follows the normal close rules: a pane left without items
 *   goes, a split left with one child collapses (layout normalisation), a tab left without
 *   panes goes and the workspace's active tab is fixed up.
 */
type Json = Record<string, unknown>;

const RETIRED_ITEM_TYPES: ReadonlySet<string> = new Set(['settings']);

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isRetired(item: unknown): boolean {
  return isObject(item) && typeof item.type === 'string' && RETIRED_ITEM_TYPES.has(item.type);
}

/** The layout node without retired items (the same object when it has none); null when empty. */
function pruneLayout(node: unknown): unknown {
  if (!isObject(node)) return node;
  const { items, children, sizes } = node;
  if (Array.isArray(items)) {
    if (!items.some(isRetired)) return node;
    const kept: unknown[] = items.filter((item) => !isRetired(item));
    const first = kept[0];
    if (!isObject(first)) return null;
    const active = kept.some((item) => isObject(item) && item.id === node.activeItemId);
    return { ...node, items: kept, activeItemId: active ? node.activeItemId : first.id };
  }
  if (!Array.isArray(children)) return node;
  const nodes: unknown[] = children;
  const weights: unknown[] = Array.isArray(sizes) ? sizes : [];
  const pruned = nodes.map(pruneLayout);
  if (pruned.every((child, index) => child === nodes[index])) return node;
  const keep = pruned.flatMap((child, index) =>
    child === null ? [] : [{ child, size: weights[index] ?? 1 }],
  );
  if (keep.length === 0) return null;
  return { ...node, children: keep.map((k) => k.child), sizes: keep.map((k) => k.size) };
}

function pruneWorkspace(workspace: unknown): unknown {
  if (!isObject(workspace) || !Array.isArray(workspace.tabs)) return workspace;
  const tabs: unknown[] = workspace.tabs;
  const pruned = tabs.map((tab) => {
    if (!isObject(tab)) return tab;
    const layout = pruneLayout(tab.layout);
    if (layout === tab.layout) return tab;
    return layout === null ? null : { ...tab, layout };
  });
  if (pruned.every((tab, index) => tab === tabs[index])) return workspace;
  const kept = pruned.filter((tab) => tab !== null);
  const first = kept[0];
  const active = kept.some((tab) => isObject(tab) && tab.id === workspace.activeTabId);
  return {
    ...workspace,
    tabs: kept,
    activeTabId: active ? workspace.activeTabId : isObject(first) ? first.id : null,
  };
}

/** `doc` (an untrusted state document) without retired items; the same object when it has none. */
export function dropRetiredItems(doc: Json): Json {
  if (!Array.isArray(doc.workspaces)) return doc;
  const workspaces: unknown[] = doc.workspaces;
  const pruned = workspaces.map(pruneWorkspace);
  return pruned.every((workspace, index) => workspace === workspaces[index])
    ? doc
    : { ...doc, workspaces: pruned };
}
