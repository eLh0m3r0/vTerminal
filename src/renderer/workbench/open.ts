/**
 * Opening non-terminal items (SPEC §3.3): the explorer, quick open, terminal path links and
 * commands all go through here.
 *
 * Target pane: the most recently focused pane of the tab whose active item is not a terminal;
 * if there is none, the active pane is split to the right — when both halves keep at least
 * `workbench.minSplitWidth` px (default 320). Without that room the item stacks into the active
 * pane and a one-time hint offers "Open to the Side" anyway. `toSide` (⌥-click, ⌘↵) always
 * splits; the pane area scrolls once panes reach their 280 px minimum. A single-click preview
 * item replaces the target pane's existing one; opening a file that is already open in the tab
 * just activates it. Markdown files open in their remembered or configured view (Source,
 * Preview, Side by Side), switched in place — never as a second item. Settings open as a tab.
 *
 * A terminal-only workspace (recovered sessions, loose terminals) never gets editors or Settings (review round 3,
 * N20): they open in the workspace with a folder used last — for files one on the same machine
 * (`fileWorkspace`), which becomes the active one; without such a workspace a file is refused
 * with a toast that says why, and Settings fill the pane area as without any workspace.
 */
import type { PaneItem, PaneItemOf } from '@shared/items';
import type { MarkdownView } from '@shared/items/editor';
import { initialMarkdownView, isMarkdown } from '../features/editor/markdownMode';
import { createLayout, findPane, listPanes } from '@shared/layout';
import { useSettings } from '../store/settings';
import { pushToast, showSettings, useUi } from '../store/ui';
import { definitionFor } from '../items/registry';
import {
  activateItem,
  activeTab,
  addItemToPane,
  addTab,
  fileWorkspace,
  moveItemTo,
  newId,
  replaceItemProps,
  selectWorkspace,
  splitWith,
  useWorkspaces,
  type TabLocation,
} from '../store/workspace';

export interface OpenOptions {
  readonly toSide?: boolean;
}

function roomToSplit(paneId: string): boolean {
  const element = document.querySelector(`[data-pane="${paneId}"]`);
  if (!element) return true;
  const minimum = useSettings.getState().values['workbench.minSplitWidth'];
  return (element.getBoundingClientRect().width - 1) / 2 >= minimum;
}

/** The "no room to split" hint is shown once per run (it explains, it does not nag). */
let noRoomHintShown = false;

function hintNoRoom(tabId: string, paneId: string, itemId: string): void {
  if (noRoomHintShown) return;
  noRoomHintShown = true;
  pushToast({
    level: 'info',
    key: 'panes.noRoomToSplit',
    params: { width: useSettings.getState().values['workbench.minSplitWidth'] },
    action: {
      key: 'panes.openToSideAnyway',
      run: () => {
        moveItemTo(tabId, itemId, { paneId, zone: 'right' });
      },
    },
  });
}

function sameTarget(a: PaneItem, b: PaneItem): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'diff' && b.type === 'diff')
    return (
      a.props.path === b.props.path && (a.props.against ?? 'head') === (b.props.against ?? 'head')
    );
  if ('path' in a.props && 'path' in b.props) return a.props.path === b.props.path;
  // The search item is a singleton: it is reused.
  return a.type === 'search';
}

function targetPane(location: TabLocation): string | null {
  const history = useUi.getState().paneHistory[location.tab.id] ?? [];
  const panes = listPanes(location.tab.layout);
  const isCandidate = (paneId: string): boolean => {
    const pane = panes.find((p) => p.id === paneId);
    const active = pane?.items.find((item) => item.id === pane.activeItemId);
    return active !== undefined && active.type !== 'terminal';
  };
  return history.find(isCandidate) ?? panes.find((pane) => isCandidate(pane.id))?.id ?? null;
}

/** Opens `item` in the active tab and returns the id of the item that is now showing it. */
export function openItem(item: PaneItem, options: OpenOptions = {}): string | null {
  if (item.type !== 'terminal') {
    const workspace = fileWorkspace(true);
    if (!workspace) {
      pushToast({ level: 'warning', key: 'panes.noFileWorkspace' });
      return null;
    }
    if (workspace.id !== useWorkspaces.getState().activeWorkspaceId) {
      selectWorkspace(workspace.id);
      if (workspace.activeTabId === null) return openInNewTab(workspace.id, item);
    }
  }
  const location = activeTab();
  if (!location) return null;
  const { tab } = location;
  if (!options.toSide) {
    for (const pane of listPanes(tab.layout)) {
      const existing = pane.items.find((candidate) => sameTarget(candidate, item));
      if (existing) {
        // An already open editor jumps to the requested position (⌘-click on "file:12").
        if (existing.type === 'editor' && item.type === 'editor' && item.props.line !== undefined) {
          const { line, column } = item.props;
          replaceItemProps(existing.id, (current) => {
            if (current.type !== 'editor') return current;
            const { column: _previous, ...props } = current.props;
            return {
              ...current,
              props: { ...props, line, ...(column !== undefined ? { column } : {}) },
            };
          });
        }
        activateItem(tab.id, pane.id, existing.id);
        return existing.id;
      }
    }
  }
  const target = options.toSide ? null : targetPane(location);
  if (target === null && (options.toSide || roomToSplit(tab.activePaneId))) {
    splitWith(tab.id, tab.activePaneId, 'right', item);
    return item.id;
  }
  const paneId = target ?? tab.activePaneId;
  const shown = placeInPane(tab, paneId, item);
  // The hint moves the item that shows the file — a replaced preview keeps its own id.
  if (target === null) hintNoRoom(tab.id, paneId, shown);
  return shown;
}

/** Adds `item` to the pane, or puts it into the pane's preview item; the id now showing it. */
function placeInPane(tab: TabLocation['tab'], paneId: string, item: PaneItem): string {
  const tabId = tab.id;
  const preview = findPane(tab.layout, paneId)?.items.find(
    (candidate) => candidate.type === 'editor' && candidate.props.preview,
  );
  if (item.type === 'editor' && item.props.preview && preview) {
    replaceItemProps(preview.id, () => ({ ...item, id: preview.id }));
    activateItem(tabId, paneId, preview.id);
    // The file the preview showed is closed: its document and watcher go unless shown elsewhere.
    definitionFor(preview).onClosed?.(preview);
    return preview.id;
  }
  addItemToPane(tabId, paneId, item);
  return item.id;
}

export interface OpenFileRequest {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  /** Single-click preview (italic, replaced by the next preview). */
  readonly preview?: boolean;
  readonly toSide?: boolean;
  /** Markdown: the view to show (else as last shown, else the setting). */
  readonly view?: MarkdownView;
}

export function openFile(request: OpenFileRequest): string | null {
  const item: PaneItemOf<'editor'> = {
    id: newId(),
    type: 'editor',
    props: {
      path: request.path,
      preview: request.preview ?? false,
      ...(request.line !== undefined ? { line: request.line } : {}),
      ...(request.column !== undefined ? { column: request.column } : {}),
      ...(isMarkdown(request.path)
        ? { view: request.view ?? initialMarkdownView(request.path) }
        : {}),
    },
  };
  const shown = openItem(item, request.toSide ? { toSide: true } : {});
  // An already open Markdown file switches to the requested view in place.
  if (shown !== null && shown !== item.id && request.view !== undefined) {
    const view = request.view;
    replaceItemProps(shown, (current) =>
      current.type === 'editor' ? { ...current, props: { ...current.props, view } } : current,
    );
  }
  return shown;
}

/** Working tree vs HEAD diff of a file (explorer "Open Diff", git badges, editor command). */
export function openDiff(path: string, options: OpenOptions = {}): string | null {
  return openItem({ id: newId(), type: 'diff', props: { path } }, options);
}

/** A new tab in `workspaceId` holding only `item`. */
function openInNewTab(workspaceId: string, item: PaneItem): string {
  const paneId = newId();
  addTab(workspaceId, { id: newId(), layout: createLayout(paneId, item), activePaneId: paneId });
  return item.id;
}

/**
 * Settings are an app-level sheet over the window (not a tab of a workspace): opens it at
 * `section`, optionally scrolled to the setting `key`.
 */
export function openSettings(section?: string, key?: string): void {
  showSettings(section, key);
}
