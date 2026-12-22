import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { decorationFor } from '@shared/explorer/git';
import { nameSet } from '@shared/explorer/names';
import { dirname, isInside, isSameOrInside } from '@shared/explorer/paths';
import { isExpandable, rangeBetween, rowKey, typeAhead, type TreeRow } from '@shared/explorer/tree';
import type { Workspace } from '@shared/state/schema';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { entryAt } from './commands';
import { showContextMenu } from './contextMenu';
import { dateGroupLabel } from './dateGroupLabel';
import {
  beginDrag,
  dragOver,
  drop,
  edgeScroll,
  endTreeDrag,
  leaveTree,
  type DropContext,
} from './dnd';
import { ExplorerIcon } from './icons';
import { collapse, expand, toggle } from './model';
import { NameInput } from './NameInput';
import {
  create,
  openPinned,
  openPreview,
  rename,
  requestFocus,
  setFocusHandler,
} from './operations';
import { focusActivePane } from '../../workbench/focus';
import { Row, type DropRole } from './Row';
import { useRows } from './rows';
import {
  clearSelection,
  select,
  setClipboard,
  setEditing,
  setFilter,
  useExplorer,
  useView,
  viewOf,
  type WorkspaceTree,
} from './store';
import { useDayChange } from './today';

const OVERSCAN = 8;
const TYPEAHEAD_RESET_MS = 700;

type DisplayRow =
  TreeRow | { readonly kind: 'new'; readonly parent: string; readonly depth: number };

export interface TreeProps {
  readonly workspace: Workspace;
  readonly tree: WorkspaceTree;
}

export function Tree({ workspace, tree }: TreeProps): React.JSX.Element {
  const t = useT();
  const locale = useSettings((state) => state.translator.locale);
  useDayChange();
  const rows = useRows(workspace.id);
  const selection = useView(workspace.id, (view) => view.selection);
  const cursor = useView(workspace.id, (view) => view.cursor);
  const anchor = useView(workspace.id, (view) => view.anchor);
  const editing = useView(workspace.id, (view) => view.editing);
  const clipboard = useExplorer((state) => state.clipboard);
  const dragging = useExplorer((state) => state.dragging);
  const dropHint = useExplorer((state) => state.drop);
  const cwd = useExplorer((state) => state.cwd);
  const revealRequest = useExplorer((state) => state.reveal);
  const filter = useView(workspace.id, (view) => view.filter);
  const git = useExplorer((state) => state.git[workspace.id]);
  const gitOn = useSettings((state) => state.values['explorer.gitDecorations']);
  const showHidden = useSettings((state) => state.values['explorer.showHidden']);
  const scroller = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewport, setViewport] = useState(400);
  const [height, setHeight] = useState(22);
  const typed = useRef({ text: '', at: 0 });

  // The inline "new item" row sits at the top of its folder.
  const display: readonly DisplayRow[] = useMemo(() => {
    if (editing?.kind !== 'new') return rows;
    const index = rows.findIndex(
      (row) => row.kind === 'entry' && row.entry.path === editing.parent,
    );
    const parentRow = rows[index];
    const depth = parentRow && parentRow.kind === 'entry' ? parentRow.depth + 1 : 0;
    const at = editing.parent === tree.root ? 0 : index + 1;
    return [
      ...rows.slice(0, at),
      { kind: 'new', parent: editing.parent, depth },
      ...rows.slice(at),
    ];
  }, [rows, editing, tree.root]);

  const keys = useMemo(
    () => display.map((row) => (row.kind === 'new' ? '\0new' : rowKey(row))),
    [display],
  );
  const selected = useMemo(() => new Set(selection), [selection]);
  const cutPaths = useMemo(
    () =>
      new Set(
        clipboard?.mode === 'cut' && clipboard.workspaceId === workspace.id ? clipboard.paths : [],
      ),
    [clipboard, workspace.id],
  );
  // aria-setsize / aria-posinset: position of each row among its siblings.
  const positions = useMemo(() => {
    const counts = new Map<string, number>();
    const result = new Map<string, { size: number; position: number }>();
    const order: [string, string][] = [];
    for (const row of display) {
      if (row.kind !== 'entry') continue;
      const parent = dirname(row.entry.path);
      const position = (counts.get(parent) ?? 0) + 1;
      counts.set(parent, position);
      order.push([row.entry.path, parent]);
      result.set(row.entry.path, { size: 0, position });
    }
    for (const [path, parent] of order) {
      const item = result.get(path);
      if (item) item.size = counts.get(parent) ?? 0;
    }
    return result;
  }, [display]);

  // --- measuring ---
  useLayoutEffect(() => {
    // The row height is a CSS token (it follows density/font settings); measure it.
    setHeight(Math.max(1, probe.current?.offsetHeight ?? 22));
    const element = scroller.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() => {
      setViewport(element.clientHeight);
    });
    observer.observe(element);
    setViewport(element.clientHeight);
    return () => {
      observer.disconnect();
    };
  }, []);

  const scrollIntoView = useCallback(
    (index: number) => {
      const element = scroller.current;
      if (!element || index < 0) return;
      const top = index * height;
      // Going up to the first entry of a date group shows its header too.
      const above = display[index - 1]?.kind === 'group' ? height : 0;
      if (top - above < element.scrollTop) element.scrollTop = top - above;
      else if (top + height > element.scrollTop + element.clientHeight)
        element.scrollTop = top + height - element.clientHeight;
    },
    [display, height],
  );

  useEffect(() => {
    if (!revealRequest) return;
    const index = keys.indexOf(revealRequest.path);
    if (index < 0) return;
    const element = scroller.current;
    if (!element) return;
    // Centre the revealed row when it is off screen.
    const top = index * height;
    if (top < element.scrollTop || top + height > element.scrollTop + element.clientHeight)
      element.scrollTop = Math.max(0, top - element.clientHeight / 2);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a reveal is requested
  }, [revealRequest?.seq, keys.length]);

  // Focused before its rows arrived (⇧⌘E right after showing the explorer): select the first row
  // as soon as there is one, so the arrow keys have somewhere to start.
  const firstPath = display.find((row) => row.kind === 'entry')?.entry.path;
  useEffect(() => {
    if (
      firstPath !== undefined &&
      document.activeElement === scroller.current &&
      viewOf(workspace.id).cursor === null
    )
      select(workspace.id, [firstPath], firstPath);
  }, [firstPath, workspace.id]);

  useEffect(() => {
    setFocusHandler(() => {
      scroller.current?.focus({ preventScroll: true });
    });
    return () => {
      setFocusHandler(null);
    };
  }, []);

  // --- helpers ---
  const entryRows = useCallback(
    () => display.flatMap((row, index) => (row.kind === 'entry' ? [{ row, index }] : [])),
    [display],
  );

  const moveCursor = (index: number, extend: boolean): void => {
    const row = display[index];
    if (!row || row.kind !== 'entry') return;
    const path = row.entry.path;
    if (extend && anchor !== null)
      select(workspace.id, rangeBetween(rows, anchor, path), path, anchor);
    else select(workspace.id, [path], path);
    scrollIntoView(index);
  };

  const cursorIndex = cursor === null ? -1 : keys.indexOf(cursor);

  const stepCursor = (delta: number, extend: boolean): void => {
    const entries = entryRows();
    if (entries.length === 0) return;
    const position = entries.findIndex((item) => item.index === cursorIndex);
    const next =
      position < 0
        ? delta > 0
          ? 0
          : entries.length - 1
        : Math.max(0, Math.min(entries.length - 1, position + delta));
    const target = entries[next];
    if (target) moveCursor(target.index, extend);
  };

  const rowAt = (target: EventTarget | null): { path: string; index: number } | null => {
    const element = target instanceof Element ? target.closest<HTMLElement>('[data-path]') : null;
    const path = element?.dataset.path;
    if (path === undefined) return null;
    return { path, index: keys.indexOf(path) };
  };

  const dropContext = (target: EventTarget | null): DropContext => {
    const hit = rowAt(target);
    const entry = hit ? entryAt(tree, hit.path) : undefined;
    if (!hit || !entry)
      return { workspaceId: workspace.id, target: tree.root, collapsedFolder: null };
    if (isExpandable(entry)) {
      return {
        workspaceId: workspace.id,
        target: entry.path,
        collapsedFolder: tree.expanded.has(entry.path) ? null : entry.path,
      };
    }
    return { workspaceId: workspace.id, target: dirname(entry.path), collapsedFolder: null };
  };

  // --- events ---
  const onClick = (event: React.MouseEvent): void => {
    const hit = rowAt(event.target);
    if (!hit) {
      if (
        event.target === event.currentTarget ||
        (event.target as Element).closest('.explorer-tree__spacer')
      )
        clearSelection(workspace.id);
      return;
    }
    const entry = entryAt(tree, hit.path);
    if (!entry) return;
    if (event.metaKey) {
      select(
        workspace.id,
        selected.has(hit.path)
          ? selection.filter((path) => path !== hit.path)
          : [...selection, hit.path],
        hit.path,
      );
      return;
    }
    if (event.shiftKey && anchor !== null) {
      select(workspace.id, rangeBetween(rows, anchor, hit.path), hit.path, anchor);
      return;
    }
    select(workspace.id, [hit.path], hit.path);
    if (isExpandable(entry)) {
      // The second click of a double click must not close the folder again.
      if (event.detail <= 1) toggle(workspace.id, hit.path);
    } else if (event.altKey) openPinned(hit.path, true);
    else openPreview(hit.path);
  };

  const onDoubleClick = (event: React.MouseEvent): void => {
    const hit = rowAt(event.target);
    const entry = hit ? entryAt(tree, hit.path) : undefined;
    if (hit && entry && !isExpandable(entry) && !event.altKey) openPinned(hit.path);
  };

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.target !== event.currentTarget) return;
    const row = cursorIndex >= 0 ? display[cursorIndex] : undefined;
    const entry = row?.kind === 'entry' ? row : undefined;
    const page = Math.max(1, Math.floor(viewport / height) - 1);
    const handled = ((): boolean => {
      switch (event.key) {
        case 'ArrowDown':
          if (event.metaKey) return false;
          stepCursor(1, event.shiftKey);
          return true;
        case 'ArrowUp':
          if (event.metaKey) return false;
          stepCursor(-1, event.shiftKey);
          return true;
        case 'PageDown':
          stepCursor(page, event.shiftKey);
          return true;
        case 'PageUp':
          stepCursor(-page, event.shiftKey);
          return true;
        case 'Home':
          stepCursor(-display.length, event.shiftKey);
          return true;
        case 'End':
          stepCursor(display.length, event.shiftKey);
          return true;
        case 'ArrowRight':
          if (!entry || !entry.expandable) return entry !== undefined;
          if (!entry.expanded) expand(workspace.id, entry.entry.path);
          else stepCursor(1, false);
          return true;
        case 'ArrowLeft': {
          if (!entry) return false;
          if (entry.expandable && entry.expanded) {
            collapse(workspace.id, entry.entry.path);
            return true;
          }
          const parent = dirname(entry.entry.path);
          if (isInside(parent, tree.root)) {
            const index = keys.indexOf(parent);
            if (index >= 0) moveCursor(index, false);
          }
          return true;
        }
        case ' ':
          if (!entry) return false;
          if (entry.expandable) toggle(workspace.id, entry.entry.path);
          else openPreview(entry.entry.path);
          return true;
        case 'Escape':
          if (clipboard?.mode === 'cut' && clipboard.workspaceId === workspace.id)
            setClipboard(null);
          else if (filter) setFilter(workspace.id, '');
          else if (cursor !== null && selection.length > 1) select(workspace.id, [cursor], cursor);
          // Nothing left to cancel: back to the pane the user came from.
          else focusActivePane();
          return true;
        default:
          break;
      }
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const now = performance.now(); // monotonic: a clock change must not join or split words
        typed.current =
          now - typed.current.at > TYPEAHEAD_RESET_MS
            ? { text: event.key, at: now }
            : { text: typed.current.text + event.key, at: now };
        const index = typeAhead(display as TreeRow[], Math.max(0, cursorIndex), typed.current.text);
        if (index >= 0) moveCursor(index, false);
        return true;
      }
      return false;
    })();
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onContextMenu = (event: React.MouseEvent): void => {
    event.preventDefault();
    const hit = rowAt(event.target);
    if (hit && !selected.has(hit.path)) select(workspace.id, [hit.path], hit.path);
    else if (hit) select(workspace.id, selection, hit.path, anchor);
    void showContextMenu({ workspace, tree }, hit === null);
  };

  const onDragStart = (event: React.DragEvent): void => {
    const hit = rowAt(event.target);
    if (!hit || editing) {
      event.preventDefault();
      return;
    }
    let paths = selection;
    if (!selected.has(hit.path)) {
      paths = [hit.path];
      select(workspace.id, paths, hit.path);
    }
    const order = new Map(keys.map((key, index) => [key, index]));
    beginDrag(
      event,
      workspace.id,
      [...paths].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)),
      tree.capabilities.localPaths,
    );
  };

  const onDragOver = (event: React.DragEvent): void => {
    if (scroller.current) edgeScroll(event, scroller.current);
    dragOver(event, dropContext(event.target));
  };

  const onDrop = (event: React.DragEvent): void => {
    drop(event, dropContext(event.target));
  };

  // --- rendering ---
  const first = Math.max(0, Math.floor(scrollTop / height) - OVERSCAN);
  const last = Math.min(display.length, Math.ceil((scrollTop + viewport) / height) + OVERSCAN);
  const decorations = gitOn ? git?.decorations : undefined;
  const dropRole = (path: string): DropRole => {
    if (!dropHint) return null;
    if (path === dropHint.target)
      return dropHint.problem === 'intoItself' ? 'invalid' : dropHint.problem ? null : 'target';
    if (
      dropHint.problem === null &&
      dropHint.target !== tree.root &&
      isInside(path, dropHint.target)
    )
      return 'inside';
    return null;
  };
  const siblingsTaken = (parent: string, except?: string): ((name: string) => boolean) => {
    const names = (tree.listings.get(parent)?.entries ?? [])
      .filter((entry) => entry.path !== except)
      .map((entry) => entry.name);
    return nameSet(names);
  };
  const rootDrop =
    dropHint?.target === tree.root
      ? dropHint.problem === 'intoItself'
        ? 'invalid'
        : dropHint.problem
          ? null
          : 'target'
      : null;

  const visible: React.ReactNode[] = [];
  for (let index = first; index < last; index += 1) {
    const row = display[index];
    if (!row) continue;
    const top = index * height;
    if (row.kind === 'new') {
      const type = editing?.kind === 'new' ? editing.type : 'file';
      visible.push(
        <div
          key="\0new"
          className="explorer-row explorer-row--editing"
          style={{ transform: `translateY(${top}px)`, '--depth': row.depth } as React.CSSProperties}
        >
          <span className="explorer-row__twisty" aria-hidden="true" />
          <ExplorerIcon
            name={type === 'directory' ? 'folder' : 'file'}
            size={15}
            className="explorer-row__icon"
          />
          <NameInput
            initial=""
            isDirectory={type === 'directory'}
            label={
              type === 'directory' ? t('explorer.names.newFolder') : t('explorer.names.newFile')
            }
            taken={siblingsTaken(row.parent)}
            showsHiddenFiles={showHidden}
            onSubmit={(name) => create(workspace.id, row.parent, name, type)}
            onCancel={() => {
              setEditing(workspace.id, null);
              requestFocus();
            }}
          />
        </div>,
      );
      continue;
    }
    if (row.kind === 'group') {
      // No data-path: clicks, drops and the context menu treat it as blank space (the root).
      visible.push(
        <div
          key={rowKey(row)}
          className="explorer-group"
          role="presentation"
          style={{ transform: `translateY(${top}px)` }}
        >
          {dateGroupLabel(row.group, t, locale)}
        </div>,
      );
      continue;
    }
    if (row.kind === 'status') {
      visible.push(
        <div
          key={rowKey(row)}
          className={`explorer-row explorer-row--status${row.status === 'error' ? ' explorer-row--error' : ''}`}
          role="treeitem"
          aria-level={row.depth + 1}
          style={{ transform: `translateY(${top}px)`, '--depth': row.depth } as React.CSSProperties}
        >
          <span className="explorer-row__twisty" aria-hidden="true" />
          {row.status === 'error' && (
            <ExplorerIcon name="warning" size={13} className="explorer-row__icon" />
          )}
          <span className="explorer-row__name">
            {row.status === 'loading'
              ? t('explorer.loading')
              : t('explorer.readError', { message: row.message ?? '' })}
          </span>
        </div>,
      );
      continue;
    }
    const { entry } = row;
    const renaming = editing?.kind === 'rename' && editing.path === entry.path;
    const place = positions.get(entry.path);
    visible.push(
      <Row
        key={entry.path}
        id={`explorer-row-${index}`}
        entry={entry}
        depth={row.depth}
        expandable={row.expandable}
        expanded={row.expanded}
        selected={selected.has(entry.path)}
        cursor={cursor === entry.path}
        cut={cutPaths.has(entry.path) || [...cutPaths].some((path) => isInside(entry.path, path))}
        dragging={dragging.some((path) => isSameOrInside(entry.path, path))}
        drop={dropRole(entry.path)}
        cwd={cwd !== null && cwd === entry.path}
        decoration={decorations ? decorationFor(decorations, entry.path) : null}
        top={top}
        setSize={place?.size ?? 1}
        position={place?.position ?? 1}
        {...(renaming
          ? {
              editor: (
                <NameInput
                  initial={entry.name}
                  isDirectory={entry.kind === 'directory'}
                  label={t('explorer.names.rename', { name: entry.name })}
                  taken={siblingsTaken(dirname(entry.path), entry.path)}
                  showsHiddenFiles={showHidden}
                  onSubmit={(name) => rename(workspace.id, entry.path, name)}
                  onCancel={() => {
                    setEditing(workspace.id, null);
                    requestFocus();
                  }}
                />
              ),
            }
          : {})}
      />,
    );
  }

  const activeId =
    cursorIndex >= first && cursorIndex < last ? `explorer-row-${cursorIndex}` : undefined;

  return (
    <div
      ref={scroller}
      className={`explorer-tree${rootDrop ? ` explorer-tree--drop-${rootDrop}` : ''}`}
      role="tree"
      aria-label={t('explorer.treeLabel', { name: workspace.name })}
      aria-multiselectable="true"
      {...(activeId ? { 'aria-activedescendant': activeId } : {})}
      tabIndex={0}
      onScroll={(event) => {
        setScrollTop(event.currentTarget.scrollTop);
      }}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onKeyDown={onKeyDown}
      onContextMenu={onContextMenu}
      onDragStart={onDragStart}
      onDragEnd={endTreeDrag}
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) leaveTree();
      }}
      onDrop={onDrop}
      onFocus={(event) => {
        // Read the store: the render's cursor may be stale when focus is handed back after an edit.
        if (event.target === event.currentTarget && viewOf(workspace.id).cursor === null) {
          const firstEntry = display.find((row) => row.kind === 'entry');
          if (firstEntry?.kind === 'entry')
            select(workspace.id, [firstEntry.entry.path], firstEntry.entry.path);
        }
      }}
    >
      <div ref={probe} className="explorer-tree__probe" aria-hidden="true" />
      <div className="explorer-tree__spacer" style={{ height: display.length * height }}>
        {visible}
      </div>
    </div>
  );
}
