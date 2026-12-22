/**
 * The visible rows of the active explorer, derived from the tree, settings, git and filter and
 * memoised on their identities — shared by the tree view, keyboard handling and commands.
 */
import type { GitDecorations } from '@shared/explorer/git';
import { decorationFor } from '@shared/explorer/git';
import { effectiveSort, flattenTree, type SortMode, type TreeRow } from '@shared/explorer/tree';
import { useSettings } from '../../store/settings';
import { useWorkspaces } from '../../store/workspace';
import { useExplorer, useView, type WorkspaceTree } from './store';

interface Inputs {
  readonly tree: WorkspaceTree | undefined;
  readonly decorations: GitDecorations | undefined;
  readonly filter: string;
  readonly sort: SortMode;
  readonly showHidden: boolean;
  readonly exclude: readonly string[];
  readonly hideIgnored: boolean;
  readonly today: number;
}

let lastInputs: Inputs | null = null;
let lastRows: readonly TreeRow[] = [];

function same(a: Inputs, b: Inputs): boolean {
  return (
    a.tree === b.tree &&
    a.decorations === b.decorations &&
    a.filter === b.filter &&
    a.sort === b.sort &&
    a.showHidden === b.showHidden &&
    a.exclude === b.exclude &&
    a.hideIgnored === b.hideIgnored &&
    a.today === b.today
  );
}

export function computeRows(inputs: Inputs): readonly TreeRow[] {
  if (lastInputs && same(lastInputs, inputs)) return lastRows;
  const { tree, decorations } = inputs;
  lastInputs = inputs;
  lastRows = tree
    ? flattenTree(tree.root, tree.listings, tree.expanded, {
        sort: effectiveSort(inputs.sort, tree.capabilities),
        showHidden: inputs.showHidden,
        excluded: new Set(inputs.exclude),
        hideIgnored: inputs.hideIgnored,
        isIgnored: (path) => (decorations ? decorationFor(decorations, path).ignored : false),
        filter: inputs.filter,
        now: inputs.today,
      })
    : [];
  return lastRows;
}

function inputsFor(
  workspaceId: string | null,
  explorer: ReturnType<typeof useExplorer.getState>,
  values: ReturnType<typeof useSettings.getState>['values'],
): Inputs {
  const gitOn = values['explorer.gitDecorations'];
  return {
    tree: workspaceId ? explorer.trees[workspaceId] : undefined,
    decorations: workspaceId && gitOn ? explorer.git[workspaceId]?.decorations : undefined,
    filter: (workspaceId ? explorer.views[workspaceId] : undefined)?.filter ?? '',
    sort: values['explorer.sort'],
    showHidden: values['explorer.showHidden'],
    exclude: values['explorer.exclude'],
    hideIgnored: values['explorer.gitIgnored'] === 'hide',
    today: explorer.today,
  };
}

/** Rows of the active workspace's explorer (outside React). */
export function currentRows(): readonly TreeRow[] {
  return computeRows(
    inputsFor(
      useWorkspaces.getState().activeWorkspaceId,
      useExplorer.getState(),
      useSettings.getState().values,
    ),
  );
}

/** Rows hook for the tree view. */
export function useRows(workspaceId: string): readonly TreeRow[] {
  const tree = useExplorer((state) => state.trees[workspaceId]);
  const git = useExplorer((state) => state.git[workspaceId]);
  const filter = useView(workspaceId, (view) => view.filter);
  const today = useExplorer((state) => state.today);
  const values = useSettings((state) => state.values);
  return computeRows({
    tree,
    decorations: values['explorer.gitDecorations'] ? git?.decorations : undefined,
    filter,
    sort: values['explorer.sort'],
    showHidden: values['explorer.showHidden'],
    exclude: values['explorer.exclude'],
    hideIgnored: values['explorer.gitIgnored'] === 'hide',
    today,
  });
}
