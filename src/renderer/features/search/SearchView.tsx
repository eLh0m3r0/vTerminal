/**
 * Workspace search (⇧⌘F): query + case / word / regex toggles, include / exclude globs and the
 * .gitignore switch; streaming, cancellable results grouped by file in a virtualised tree with
 * full keyboard navigation (↓ from the field, ↑ ↓ ← → ↵ ⌘↵, esc back to the field).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { relativeTo } from '@shared/documents/files';
import type { SearchQuery } from '@shared/ipc/services/search';
import { SEARCH_LIMITS, type SearchItemProps } from '@shared/items/search';
import { isFileWorkspace, type FileWorkspace } from '@shared/state/schema';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { VirtualList } from '../../components/palette/VirtualList';
import { useT } from '../../i18n';
import type { ItemViewProps } from '../../items/registry';
import { replaceItemProps } from '../../store/workspace';
import { claimTypeahead } from '../../workbench/typeahead';
import { openFile } from '../../workbench/open';
import { basename } from '../../workbench/paths';
import { useSearchFocus } from './open';
import { flattenResults, lineParts, parentRow, type ResultRow } from './results';
import { installSearchEvents, searchSession } from './session';
import '../../components/palette/palette.css';
import './search.css';

installSearchEvents();

const ROW_HEIGHT = 24;
const TYPING_DELAY_MS = 250;

type Toggle = 'caseSensitive' | 'wholeWord' | 'regex';

function queryOf(props: SearchItemProps, text: string): SearchQuery | null {
  if (text === '') return null;
  return {
    text,
    caseSensitive: props.caseSensitive ?? false,
    wholeWord: props.wholeWord ?? false,
    regex: props.regex ?? false,
    include: props.include ?? '',
    exclude: props.exclude ?? '',
    useIgnoreFiles: props.useIgnoreFiles ?? true,
  };
}

function sameQuery(a: SearchQuery | null, b: SearchQuery | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A terminal-only workspace has no folder to search (only a crafted state puts one there). */
export default function SearchView(props: ItemViewProps<'search'>): React.JSX.Element {
  const t = useT();
  const { workspace } = props;
  if (!isFileWorkspace(workspace))
    return (
      <div className="search-view">
        <p className="search-view__status-text search-view__status-text--muted">
          {t('search.status.noFolder')}
        </p>
      </div>
    );
  return <FolderSearchView {...props} workspace={workspace} />;
}

function FolderSearchView({
  item,
  workspace,
  visible,
}: ItemViewProps<'search'> & { readonly workspace: FileWorkspace }): React.JSX.Element {
  const t = useT();
  const session = searchSession(item.id);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const props = item.props;
  const [text, setText] = useState(props.query);
  const [lastPropQuery, setLastPropQuery] = useState(props.query);
  if (props.query !== lastPropQuery) {
    // The query was set from outside (⇧⌘F with a selection).
    setLastPropQuery(props.query);
    setText(props.query);
  }
  const [active, setActive] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const focusRequest = useSearchFocus((state) => state[item.id] ?? 0);

  const update = (patch: Partial<SearchItemProps>): void => {
    replaceItemProps(item.id, (current) =>
      current.type === 'search' ? { ...current, props: { ...current.props, ...patch } } : current,
    );
  };

  // Run the search when the (debounced) query or an option changes.
  const wanted = queryOf(props, text);
  const wantedKey = JSON.stringify(wanted);
  const itemId = item.id;
  useEffect(() => {
    const query = JSON.parse(wantedKey) as SearchQuery | null;
    if (sameQuery(query, session.getSnapshot().query)) return undefined;
    const timer = window.setTimeout(() => {
      if (query === null) session.clear();
      else session.run(workspace.id, workspace.root, query);
      // Persist the query text (state.json) once it is searched, not on every keystroke.
      replaceItemProps(itemId, (current) =>
        current.type === 'search' && current.props.query !== (query?.text ?? '')
          ? { ...current, props: { ...current.props, query: query?.text ?? '' } }
          : current,
      );
    }, TYPING_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [wantedKey, session, workspace.id, workspace.root, itemId]);

  useLayoutEffect(() => {
    if (!visible) return;
    inputRef.current?.focus();
    inputRef.current?.select();
    // What was typed while the view was loading replaces the (selected) query (QA Q2).
    const typed = claimTypeahead();
    if (typed && typed.text !== '')
      replaceItemProps(item.id, (current) =>
        current.type === 'search'
          ? { ...current, props: { ...current.props, query: typed.text } }
          : current,
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the item id never changes
  }, [focusRequest, visible]);

  const rows = useMemo(
    () => flattenResults(snapshot.files, snapshot.collapsed),
    [snapshot.files, snapshot.collapsed],
  );
  const current = Math.min(active, rows.length - 1);

  const openRow = (row: ResultRow, toSide: boolean): void => {
    if (row.kind === 'file') {
      session.toggle(row.path);
      return;
    }
    openFile({
      path: row.path,
      line: row.line.line,
      column: row.line.column,
      preview: !toSide,
      ...(toSide ? { toSide: true } : {}),
    });
  };

  const onListKey = (event: React.KeyboardEvent): void => {
    const row = rows[current];
    switch (event.key) {
      case 'ArrowDown':
        setActive(Math.min(rows.length - 1, current + 1));
        break;
      case 'ArrowUp':
        if (current <= 0) inputRef.current?.focus();
        else setActive(current - 1);
        break;
      case 'ArrowRight':
        if (row?.kind === 'file' && row.collapsed) session.toggle(row.path, false);
        else if (row?.kind === 'file') setActive(current + 1);
        break;
      case 'ArrowLeft':
        if (row?.kind === 'file' && !row.collapsed) session.toggle(row.path, true);
        else if (row?.kind === 'line') setActive(parentRow(rows, current));
        break;
      case 'Enter':
        if (row) openRow(row, event.metaKey);
        break;
      case 'Escape':
        inputRef.current?.focus();
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  const onInputKey = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown' && rows.length > 0) {
      event.preventDefault();
      setActive(Math.max(0, current));
      listRef.current?.querySelector<HTMLElement>('.virtual-list')?.focus();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const query = queryOf(props, text);
      if (query) session.run(workspace.id, workspace.root, query);
    } else if (event.key === 'Escape' && snapshot.status === 'searching') {
      event.preventDefault();
      session.stop();
    }
  };

  const toggle = (name: Toggle, label: string, glyph: string): React.JSX.Element => (
    <button
      type="button"
      className="search-view__toggle"
      aria-pressed={props[name] ?? false}
      aria-label={label}
      title={label}
      onClick={() => {
        update({ [name]: !(props[name] ?? false) });
      }}
    >
      {glyph}
    </button>
  );

  const summary = snapshot.summary;
  const status = ((): { text: string; tone: 'muted' | 'danger'; detail?: string } | null => {
    if (snapshot.error)
      return { text: t('search.status.failed', { message: snapshot.error }), tone: 'danger' };
    if (wanted === null)
      return { text: t('search.status.empty', { name: workspace.name }), tone: 'muted' };
    if (snapshot.status === 'searching')
      return { text: t('search.status.searching'), tone: 'muted' };
    if (snapshot.status === 'cancelled')
      return { text: t('search.status.cancelled'), tone: 'muted' };
    if (summary?.problem) {
      const { kind, message } = summary.problem;
      // What is wrong in words, ripgrep's (or grep's) own text only as the detail below.
      if (kind === 'invalid-pattern')
        return {
          text: /glob/i.test(message)
            ? t('search.status.invalidGlob')
            : wanted.regex
              ? t('search.status.invalidRegex')
              : t('search.status.invalidPattern'),
          tone: 'danger',
          detail: message,
        };
      const key = kind === 'unavailable' ? 'search.status.unavailable' : 'search.status.failed';
      return { text: t(key, { message }), tone: 'danger' };
    }
    if (summary && summary.matches === 0)
      return { text: t('search.status.noResults'), tone: 'muted' };
    return null;
  })();
  const counts =
    snapshot.files.length > 0
      ? `${t('search.status.results', { count: summary?.matches ?? snapshot.files.reduce((n, f) => n + f.lines.length, 0) })} ${t('search.status.inFiles', { count: snapshot.files.length })}`
      : null;

  return (
    <div
      className="search-view"
      role="search"
      aria-label={t('search.label', { name: workspace.name })}
    >
      <div className="search-view__form">
        <div className="search-view__row">
          <div className="search-view__field">
            <Icon name="search" size={14} className="search-view__field-icon" />
            <input
              ref={inputRef}
              className="search-view__input"
              type="text"
              spellCheck={false}
              autoComplete="off"
              placeholder={t('search.placeholder')}
              aria-label={t('search.placeholder')}
              maxLength={SEARCH_LIMITS.query}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
              }}
              onKeyDown={onInputKey}
            />
            {toggle('caseSensitive', t('search.caseSensitive'), 'Aa')}
            {toggle('wholeWord', t('search.wholeWord'), 'ab')}
            {toggle('regex', t('search.regex'), '.*')}
          </div>
          <IconButton
            icon="filter"
            size="md"
            label={t('search.toggleFilters')}
            pressed={props.filters ?? false}
            onClick={() => {
              update({ filters: !(props.filters ?? false) });
            }}
          />
        </div>
        {props.filters && (
          <div className="search-view__filters">
            <label className="search-view__filter">
              <span>{t('search.include')}</span>
              <input
                className="search-view__input search-view__input--small"
                type="text"
                spellCheck={false}
                placeholder={t('search.includePlaceholder')}
                maxLength={SEARCH_LIMITS.filter}
                defaultValue={props.include ?? ''}
                onChange={(event) => {
                  update({ include: event.target.value });
                }}
              />
            </label>
            <label className="search-view__filter">
              <span>{t('search.exclude')}</span>
              <input
                className="search-view__input search-view__input--small"
                type="text"
                spellCheck={false}
                placeholder={t('search.excludePlaceholder')}
                maxLength={SEARCH_LIMITS.filter}
                defaultValue={props.exclude ?? ''}
                onChange={(event) => {
                  update({ exclude: event.target.value });
                }}
              />
            </label>
            <label className="search-view__check">
              <input
                type="checkbox"
                checked={props.useIgnoreFiles ?? true}
                onChange={(event) => {
                  update({ useIgnoreFiles: event.target.checked });
                }}
              />
              <span>{t('search.useIgnoreFiles')}</span>
            </label>
          </div>
        )}
        <div className="search-view__status" aria-live="polite">
          {status && (
            <span className={`search-view__status-text search-view__status-text--${status.tone}`}>
              {status.text}
              {status.detail !== undefined && (
                <span className="search-view__status-detail" data-search-detail>
                  {t('errors.detail', { detail: status.detail })}
                </span>
              )}
            </span>
          )}
          {counts && (
            <span className="search-view__counts" data-search-counts>
              {counts}
            </span>
          )}
          {summary?.truncated && (
            <span className="search-view__note">
              {t('search.status.truncated', { count: summary.matches })}
            </span>
          )}
          {summary?.notice?.kind === 'grep-fallback' && (
            <span className="search-view__note" data-search-notice="grep">
              {t('ssh.remote.rgMissing', {
                host: workspace.sshHost ?? workspace.name,
                limit: summary.notice.limit,
              })}
            </span>
          )}
          <span className="search-view__spacer" />
          {snapshot.status === 'searching' && (
            <IconButton
              icon="close"
              size="sm"
              label={t('search.stop')}
              onClick={() => session.stop()}
            />
          )}
          {snapshot.files.length > 0 && (
            <>
              <IconButton
                icon="chevronUp"
                size="sm"
                label={t('search.collapseAll')}
                onClick={() => session.setAllCollapsed(true)}
              />
              <IconButton
                icon="chevronDown"
                size="sm"
                label={t('search.expandAll')}
                onClick={() => session.setAllCollapsed(false)}
              />
            </>
          )}
        </div>
      </div>
      <div ref={listRef} className="search-view__results">
        {rows.length > 0 && (
          <VirtualList
            role="tree"
            aria-label={t('search.results')}
            tabIndex={0}
            className="search-view__list"
            count={rows.length}
            rowHeight={ROW_HEIGHT}
            activeIndex={current}
            aria-activedescendant={current >= 0 ? `${item.id}-row-${current}` : undefined}
            onKeyDown={onListKey}
            onFocus={() => {
              if (current < 0) setActive(0);
            }}
            renderRow={(index) => {
              const row = rows[index] as ResultRow;
              const selected = index === current;
              if (row.kind === 'file') {
                const relative = relativeTo(row.path, workspace.root);
                const directory = relative.slice(
                  0,
                  Math.max(0, relative.length - basename(relative).length - 1),
                );
                return (
                  <div
                    id={`${item.id}-row-${index}`}
                    className="search-row search-row--file"
                    role="treeitem"
                    aria-level={1}
                    aria-expanded={!row.collapsed}
                    aria-selected={selected}
                    onClick={() => {
                      setActive(index);
                      session.toggle(row.path);
                    }}
                  >
                    <Icon
                      name={row.collapsed ? 'chevronRight' : 'chevronDown'}
                      size={12}
                      className="search-row__chevron"
                    />
                    <Icon name="file" size={14} className="search-row__icon" />
                    <span className="search-row__name">{basename(row.path)}</span>
                    <span className="search-row__dir">{directory}</span>
                    <span
                      className="search-row__count"
                      aria-label={t('search.fileMatches', { count: row.matches })}
                    >
                      {row.matches}
                    </span>
                  </div>
                );
              }
              return (
                <div
                  id={`${item.id}-row-${index}`}
                  className="search-row search-row--line"
                  role="treeitem"
                  aria-level={2}
                  aria-selected={selected}
                  data-search-line={`${row.path}:${row.line.line}`}
                  onClick={(event) => {
                    setActive(index);
                    openRow(row, event.metaKey);
                  }}
                  onDoubleClick={() => {
                    openFile({ path: row.path, line: row.line.line, column: row.line.column });
                  }}
                >
                  <span className="search-row__line-number">{row.line.line}</span>
                  <span className="search-row__text">
                    {lineParts(row.line).map((part, partIndex) =>
                      part.match ? (
                        <mark key={partIndex} className="search-row__match">
                          {part.text}
                        </mark>
                      ) : (
                        <span key={partIndex}>{part.text}</span>
                      ),
                    )}
                  </span>
                </div>
              );
            }}
          />
        )}
      </div>
    </div>
  );
}
