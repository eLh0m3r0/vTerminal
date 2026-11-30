/**
 * Quick open (⌘P): files of the active workspace (rg --files, cached in main and here),
 * recently opened files first, plus workspaces, tabs and open items. "path:line[:col]" jumps;
 * ":line" jumps in the active editor. Ranking runs on a deferred query, so typing never waits.
 */
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import { relativeTo } from '@shared/documents/files';
import type { PaneItem } from '@shared/items';
import { listPanes } from '@shared/layout';
import {
  isFileWorkspace,
  type FileWorkspace,
  type Tab,
  type Workspace,
} from '@shared/state/schema';
import { Icon, type IconName } from '../../components/Icon';
import { Palette, type PaletteAcceptOptions } from '../../components/palette/Palette';
import { bridge, call } from '../../ipc';
import { t as translate, useT } from '../../i18n';
import { useSessions } from '../../store/sessions';
import {
  activateItem,
  activeWorkspace,
  selectTab,
  selectWorkspace,
  useWorkspaces,
} from '../../store/workspace';
import { openFile } from '../../workbench/open';
import { basename } from '../../workbench/paths';
import { activeFileItem } from '../editor/runtime';
import { useAgents } from '../agents/store';
import { primaryItem, terminalTitle } from '../tabs/tabTitles';
import { fold, highlightRuns } from '../../components/palette/fuzzy';
import { parseQuickOpenQuery } from './query';
import { rankEntries, type QuickOpenEntry, type RankedEntry } from './rank';
import { closeQuickOpen } from './state';
import './quickopen.css';
import { userMessage } from '../../workbench/errors';

interface FileListState {
  readonly status: 'loading' | 'ready' | 'failed';
  readonly files: readonly {
    readonly path: string;
    readonly label: string;
    readonly lower: string;
  }[];
  readonly truncated: boolean;
  readonly message?: string;
  /** Remote host without ripgrep: listed with `find`. */
  readonly tool?: 'rg' | 'find';
}

// ---------------------------------------------------------------------------------------------
// File lists per workspace (kept while the app runs; main refreshes after file changes)
// ---------------------------------------------------------------------------------------------

const lists = new Map<string, FileListState>();
const listeners = new Set<() => void>();
const loading = new Set<string>();

function notify(): void {
  for (const listener of listeners) listener();
}

function loadList(workspace: FileWorkspace): void {
  if (loading.has(workspace.id)) return;
  loading.add(workspace.id);
  if (!lists.has(workspace.id))
    lists.set(workspace.id, { status: 'loading', files: [], truncated: false });
  notify();
  call(bridge.search.listFiles(workspace.id, workspace.root))
    .then((list) => {
      const prefix = workspace.root === '/' ? '/' : `${workspace.root}/`;
      lists.set(workspace.id, {
        status: 'ready',
        truncated: list.truncated,
        ...(list.tool ? { tool: list.tool } : {}),
        files: list.files.map((relative) => ({
          path: `${prefix}${relative}`,
          label: relative,
          lower: fold(relative),
        })),
      });
    })
    .catch((error: unknown) => {
      lists.set(workspace.id, {
        status: 'failed',
        files: [],
        truncated: false,
        message: userMessage(error),
      });
    })
    .finally(() => {
      loading.delete(workspace.id);
      notify();
    });
}

bridge.search.on('filesChanged', (root) => {
  for (const workspace of useWorkspaces.getState().workspaces) {
    if (
      isFileWorkspace(workspace) &&
      workspace.root === root &&
      lists.has(workspace.id) &&
      listeners.size > 0
    )
      loadList(workspace);
  }
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// ---------------------------------------------------------------------------------------------
// Entries
// ---------------------------------------------------------------------------------------------

function itemLabel(item: PaneItem): { label: string; icon: IconName } {
  switch (item.type) {
    case 'terminal': {
      const info = useSessions.getState().infos[item.props.sessionId];
      const title = info?.title ?? '';
      return {
        label: title !== '' ? title : basename(info?.cwd ?? item.props.cwd),
        icon: 'terminal',
      };
    }
    case 'editor':
      return { label: basename(item.props.path), icon: 'file' };
    case 'preview':
      return {
        label: translate('preview.titleSuffix', { name: basename(item.props.path) }),
        icon: 'preview',
      };
    case 'diff':
      return {
        label: translate(item.props.against === 'disk' ? 'diff.title.disk' : 'diff.title.head', {
          name: basename(item.props.path),
        }),
        icon: 'diff',
      };
    case 'search':
      return { label: translate('items.search.title'), icon: 'search' };
  }
}

/** The tab's stable title (see tabs/tabTitles.ts). */
function tabLabel(tab: Tab): string {
  if (tab.title) return tab.title;
  const item = primaryItem(tab);
  if (item?.type !== 'terminal') return item ? itemLabel(item).label : translate('tabs.untitled');
  const { sessionId } = item.props;
  return terminalTitle(
    translate,
    item,
    useSessions.getState().infos[sessionId],
    useAgents.getState().views[sessionId],
  );
}

type Target =
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'workspace'; readonly workspaceId: string }
  | { readonly kind: 'tab'; readonly tabId: string }
  | {
      readonly kind: 'item';
      readonly tabId: string;
      readonly paneId: string;
      readonly itemId: string;
    };

interface Navigation {
  readonly entries: QuickOpenEntry[];
  readonly targets: Map<string, Target>;
  readonly icons: Map<string, IconName>;
}

function navigationEntries(workspaces: readonly Workspace[]): Navigation {
  const entries: QuickOpenEntry[] = [];
  const targets = new Map<string, Target>();
  const icons = new Map<string, IconName>();
  const add = (entry: QuickOpenEntry, target: Target, icon: IconName): void => {
    entries.push(entry);
    targets.set(entry.key, target);
    icons.set(entry.key, icon);
  };
  const several = workspaces.length > 1;
  for (const workspace of workspaces) {
    add(
      {
        kind: 'workspace',
        key: `w:${workspace.id}`,
        label: workspace.name,
        lower: fold(workspace.name),
        detail: workspace.root ?? translate('sessions.recovered.detail'),
      },
      { kind: 'workspace', workspaceId: workspace.id },
      'folder',
    );
    for (const tab of workspace.tabs) {
      const label = tabLabel(tab);
      add(
        {
          kind: 'tab',
          key: `t:${tab.id}`,
          label,
          lower: fold(label),
          detail: several ? workspace.name : '',
        },
        { kind: 'tab', tabId: tab.id },
        'splitRight',
      );
      for (const pane of listPanes(tab.layout)) {
        for (const item of pane.items) {
          const { label: itemText, icon } = itemLabel(item);
          // Where it is, without repeating what the row already says.
          const where = [
            ...(label !== itemText ? [label] : []),
            ...(several ? [workspace.name] : []),
          ].join(' · ');
          add(
            {
              kind: 'item',
              key: `i:${item.id}`,
              label: itemText,
              lower: fold(itemText),
              detail: where,
            },
            { kind: 'item', tabId: tab.id, paneId: pane.id, itemId: item.id },
            icon,
          );
        }
      }
    }
  }
  return { entries, targets, icons };
}

function fileEntries(
  workspace: Workspace | null,
  list: FileListState | undefined,
): QuickOpenEntry[] {
  // A terminal-only workspace has no folder and so no files.
  if (!workspace || !isFileWorkspace(workspace)) return [];
  const recent = new Map((workspace.recentFiles ?? []).map((path, index) => [path, index]));
  const entries: QuickOpenEntry[] = [];
  const listed = new Set<string>();
  for (const file of list?.files ?? []) {
    listed.add(file.path);
    entries.push({
      kind: 'file',
      key: `f:${file.path}`,
      path: file.path,
      label: file.label,
      lower: file.lower,
      recent: recent.get(file.path) ?? null,
    });
  }
  // Recent files outside the list (outside the root, ignored, or the list is still loading).
  for (const [path, index] of recent) {
    if (listed.has(path)) continue;
    const label = relativeTo(path, workspace.root);
    entries.push({
      kind: 'file',
      key: `f:${path}`,
      path,
      label,
      lower: fold(label),
      recent: index,
    });
  }
  return entries;
}

// ---------------------------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------------------------

function Highlighted({
  text,
  positions,
}: {
  readonly text: string;
  readonly positions: readonly number[];
}): React.JSX.Element {
  return (
    <>
      {highlightRuns(text, positions).map((run, index) =>
        run.match ? (
          <mark key={index} className="quick-open__match">
            {run.text}
          </mark>
        ) : (
          <span key={index}>{run.text}</span>
        ),
      )}
    </>
  );
}

/** A ranked entry, or the ":line" jump in the active editor. */
type Row =
  | ({ readonly kind: 'entry' } & RankedEntry)
  | {
      readonly kind: 'goto';
      readonly path: string;
      readonly line: number;
      readonly column?: number;
    };

export default function QuickOpen(): React.JSX.Element {
  const t = useT();
  const workspaces = useWorkspaces((state) => state.workspaces);
  const workspace = useWorkspaces((state) => activeWorkspace(state));
  const [query, setQuery] = useState('');
  const deferred = useDeferredValue(query);
  const getList = useCallback(() => (workspace ? lists.get(workspace.id) : undefined), [workspace]);
  const list = useSyncExternalStore(subscribe, getList);

  useEffect(() => {
    // A terminal-only workspace ("Recovered sessions") has no folder to list.
    if (workspace && isFileWorkspace(workspace)) loadList(workspace);
  }, [workspace]);

  const navigation = useMemo(() => navigationEntries(workspaces), [workspaces]);
  const files = useMemo(() => fileEntries(workspace, list), [workspace, list]);
  const parsed = parseQuickOpenQuery(deferred);
  const ranked: RankedEntry[] = useMemo(
    () => rankEntries([...files, ...navigation.entries], parsed.query),
    [files, navigation, parsed.query],
  );

  const onAccept = (row: Row, options: PaletteAcceptOptions): void => {
    closeQuickOpen();
    if (row.kind === 'goto') {
      openFile({
        path: row.path,
        line: row.line,
        ...(row.column !== undefined ? { column: row.column } : {}),
      });
      return;
    }
    const { entry } = row;
    const position = {
      ...(parsed.line !== undefined ? { line: parsed.line } : {}),
      ...(parsed.column !== undefined ? { column: parsed.column } : {}),
    };
    if (entry.kind === 'file') {
      openFile({ path: entry.path, ...position, ...(options.alternate ? { toSide: true } : {}) });
      return;
    }
    const target = navigation.targets.get(entry.key);
    if (!target) return;
    switch (target.kind) {
      case 'workspace':
        selectWorkspace(target.workspaceId);
        break;
      case 'tab':
        selectTab(target.tabId);
        break;
      case 'item':
        selectTab(target.tabId);
        activateItem(target.tabId, target.paneId, target.itemId);
        break;
      case 'file':
        break;
    }
  };

  // ":42" jumps inside the active editor.
  const activePath = activeFileItem()?.path ?? null;
  const rows: Row[] = useMemo(() => {
    if (parsed.query === '' && parsed.line !== undefined) {
      return activePath !== null
        ? [
            {
              kind: 'goto',
              path: activePath,
              line: parsed.line,
              ...(parsed.column !== undefined ? { column: parsed.column } : {}),
            },
          ]
        : [];
    }
    return ranked.map((entry) => ({ kind: 'entry', ...entry }));
  }, [ranked, parsed.query, parsed.line, parsed.column, activePath]);

  const footer = ((): string => {
    if (list?.status === 'loading') return t('search.quickOpen.indexing');
    if (list?.status === 'failed')
      return t('search.quickOpen.unavailable', { message: list.message ?? '' });
    const remote = workspace?.kind === 'ssh' ? (workspace.sshHost ?? workspace.name) : null;
    if (list?.truncated && remote !== null)
      return t('ssh.remote.filesCapped', { host: remote, limit: list.files.length });
    if (list?.truncated) return t('search.quickOpen.truncated', { count: list.files.length });
    if (list?.tool === 'find' && remote !== null)
      return t('ssh.remote.findFallback', { host: remote });
    return t('search.quickOpen.hint');
  })();

  return (
    <Palette<Row>
      label={t('search.quickOpen.label')}
      placeholder={t('search.quickOpen.placeholder')}
      query={query}
      onQueryChange={setQuery}
      items={rows}
      pending={
        query !== deferred ||
        (parseQuickOpenQuery(query).query !== '' && list?.status === 'loading')
      }
      getKey={(row) => (row.kind === 'goto' ? 'goto' : row.entry.key)}
      onAccept={onAccept}
      onClose={closeQuickOpen}
      empty={t('search.quickOpen.noResults', { query: deferred })}
      // Without a query the list is grouped (recent files, open items, tabs, workspaces); with
      // one, results of every kind are ranked together and each row says what it is.
      {...(parsed.query === ''
        ? {
            groupOf: (row: Row) =>
              row.kind === 'goto'
                ? undefined
                : t(
                    `search.quickOpen.groups.${row.entry.kind === 'file' ? 'recent' : row.entry.kind}`,
                  ),
          }
        : {})}
      footer={footer}
      renderItem={(row) => {
        if (row.kind === 'goto') {
          return (
            <>
              <Icon name="arrowDown" size={14} className="quick-open__icon" />
              <span className="quick-open__name">
                {t('search.quickOpen.gotoLine', { line: row.line })}
              </span>
              <span className="quick-open__detail">{basename(row.path)}</span>
            </>
          );
        }
        const { entry, match } = row;
        const icon: IconName =
          entry.kind === 'file' ? 'file' : (navigation.icons.get(entry.key) ?? 'file');
        const name = entry.kind === 'file' ? basename(entry.label) : entry.label;
        const nameStart = entry.kind === 'file' ? entry.label.length - name.length : 0;
        const namePositions = match.positions
          .filter((p) => p >= nameStart)
          .map((p) => p - nameStart);
        const dirPositions = match.positions.filter((p) => p < nameStart);
        const directory = entry.kind === 'file' ? entry.label.slice(0, nameStart) : entry.detail;
        return (
          <>
            <Icon name={icon} size={14} className="quick-open__icon" />
            <span className="quick-open__name" data-kind={entry.kind}>
              <Highlighted text={name} positions={namePositions} />
            </span>
            <span className="quick-open__detail">
              {entry.kind === 'file' ? (
                <Highlighted text={directory} positions={dirPositions} />
              ) : (
                directory
              )}
            </span>
            {parsed.query !== '' && (
              <span className="quick-open__kind">
                {entry.kind === 'file'
                  ? entry.recent !== null
                    ? t('search.quickOpen.kind.recent')
                    : ''
                  : t(`search.quickOpen.kind.${entry.kind}`)}
              </span>
            )}
          </>
        );
      }}
    />
  );
}
