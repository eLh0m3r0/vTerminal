/**
 * Always-loaded half of the editor feature: lazy loading of the document model, close
 * confirmations, recent files, hot-exit restore at startup, renamed files, and the command
 * handlers of editors, previews, diffs and search. Nothing here imports CodeMirror.
 */
import { capabilitiesFor } from '@shared/host/capabilities';
import type { PaneItem, PaneItemOf } from '@shared/items';
import { allItems, findPane } from '@shared/layout';
import { registerCommandHandlers } from '../../commands/registry';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { pushToast } from '../../store/ui';
import {
  activeTab,
  addItemToPane,
  locateItem,
  newId,
  replaceItemProps,
  setWorkspaceRecentFiles,
  useWorkspaces,
  type Workspace,
} from '../../store/workspace';
import { reloadable } from '../../workbench/chunks';
import { movedPath, onFileEvent, revealInExplorer } from '../../workbench/fileEvents';
import { showRightSidebar } from '../../workbench/sidebars';
import { focusInPane, registerFindHandler } from '../../workbench/find';
import { openDiff } from '../../workbench/open';
import { basename } from '../../workbench/paths';
import { logWarning, reportError } from '../../workbench/report';
import { openQuickOpen } from '../quickopen/state';
import { openSearchItem } from '../search/open';
import type * as ModelModule from './model';
import type { EditorSession } from './model';
import { keyFor, metaFor, registerBackups, useDocuments } from './store';
import { isMarkdown, markdownViewOf, setMarkdownView, togglePreview } from './markdownMode';
import { userMessage } from '../../workbench/errors';

type Model = typeof ModelModule;

let model: Model | null = null;
/** Set by the model module when it is evaluated (views import it directly, not via loadModel). */
let modelEvaluated = false;

export function noteModelLoaded(): void {
  modelEvaluated = true;
}

const importModel = reloadable(
  () =>
    import('./model').then((loaded) => {
      model = loaded;
      return loaded;
    }),
  'the editor',
);

/** The lazily loaded document model (CodeMirror); a failed load is tried again next time. */
export function loadModel(): Promise<Model> {
  return model ? Promise.resolve(model) : importModel();
}

/** Items whose content is a file (they keep its document alive). */
export function filePathOf(item: PaneItem): string | null {
  return item.type === 'editor' || item.type === 'preview' || item.type === 'diff'
    ? item.props.path
    : null;
}

export function referencedDocumentKeys(): Set<string> {
  const keys = new Set<string>();
  const state = useDocuments.getState();
  for (const workspace of useWorkspaces.getState().workspaces) {
    for (const tab of workspace.tabs) {
      for (const item of allItems(tab.layout)) {
        const path = filePathOf(item);
        const key = path === null ? null : keyFor(workspace.id, path, state);
        if (key) keys.add(key);
      }
    }
  }
  return keys;
}

// ---------------------------------------------------------------------------------------------
// Closing
// ---------------------------------------------------------------------------------------------

/** Keys the user chose "Don't Save" for while closing (consumed after the items are gone). */
const discarded = new Set<string>();
let closedItems: string[] = [];
let releaseScheduled = false;

function otherItemsShowing(key: string, exceptItemId: string): boolean {
  const state = useDocuments.getState();
  for (const workspace of useWorkspaces.getState().workspaces) {
    for (const tab of workspace.tabs) {
      for (const item of allItems(tab.layout)) {
        if (item.id === exceptItemId) continue;
        const path = filePathOf(item);
        if (path !== null && keyFor(workspace.id, path, state) === key) return true;
      }
    }
  }
  return false;
}

/**
 * Save / Don't Save / Cancel for the last item showing a dirty document. `force` (closing a
 * whole workspace, a process exit) never discards unsaved text without asking.
 */
export async function confirmCloseDocumentItem(item: PaneItem): Promise<boolean> {
  const path = filePathOf(item);
  const location = locateItem(item.id);
  if (path === null || !location) return true;
  const meta = metaFor(location.workspace.id, path);
  if (!meta?.dirty || otherItemsShowing(meta.key, item.id)) return true;
  try {
    const choice = await call(bridge.documents.askSave([basename(path)]));
    if (choice === 'cancel') return false;
    if (choice === 'discard') {
      discarded.add(meta.key);
      return true;
    }
    const loaded = await loadModel();
    return await loaded.saveDocument(location.workspace.id, path);
  } catch (error) {
    reportError('editor.saveFailed', { name: basename(path), message: userMessage(error) }, error);
    return false;
  }
}

/** After an item closed: release its session and documents nobody shows any more. */
export function documentItemClosed(item: PaneItem): void {
  closedItems.push(item.id);
  if (releaseScheduled) return;
  releaseScheduled = true;
  // Items of one close batch are removed together; release once afterwards.
  queueMicrotask(() => {
    releaseScheduled = false;
    const ids = closedItems;
    closedItems = [];
    const discardedNow = new Set(discarded);
    discarded.clear();
    if (!model && !modelEvaluated && Object.keys(useDocuments.getState().backups).length === 0)
      return;
    void loadModel().then((loaded) =>
      loaded.releaseClosed(ids, referencedDocumentKeys(), discardedNow),
    );
  });
}

// ---------------------------------------------------------------------------------------------
// Recent files
// ---------------------------------------------------------------------------------------------

const MAX_RECENT = 50;

export function recordRecentFile(workspaceId: string, path: string): void {
  const workspace = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
  if (!workspace) return;
  const current = workspace.recentFiles ?? [];
  if (current[0] === path) return;
  setWorkspaceRecentFiles(
    workspaceId,
    [path, ...current.filter((p) => p !== path)].slice(0, MAX_RECENT),
  );
}

// ---------------------------------------------------------------------------------------------
// Active item helpers
// ---------------------------------------------------------------------------------------------

export interface ActiveFileItem {
  readonly workspace: Workspace;
  readonly tabId: string;
  readonly paneId: string;
  readonly item: PaneItem;
  readonly path: string;
}

export function activeFileItem(): ActiveFileItem | null {
  const location = activeTab();
  if (!location) return null;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  const path = item ? filePathOf(item) : null;
  if (!pane || !item || path === null) return null;
  return { workspace: location.workspace, tabId: location.tab.id, paneId: pane.id, item, path };
}

/** Turns a preview (italic) editor item into a regular one. */
export function pinItem(itemId: string): void {
  replaceItemProps(itemId, (current) =>
    current.type === 'editor' && current.props.preview
      ? { ...current, props: { ...current.props, preview: false } }
      : current,
  );
}

// ---------------------------------------------------------------------------------------------
// Startup: hot-exit backups, renamed files
// ---------------------------------------------------------------------------------------------

function isShown(workspaceId: string, path: string): boolean {
  const workspace = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
  return (
    workspace?.tabs.some((tab) => allItems(tab.layout).some((item) => filePathOf(item) === path)) ??
    false
  );
}

/** Restores unsaved buffers of the last session; ones no item shows any more are reopened. */
async function restoreBackups(): Promise<void> {
  const backups = await call(bridge.documents.listBackups());
  if (backups.length === 0) return;
  const workspaces = useWorkspaces.getState().workspaces;
  const usable = backups.filter((backup) => workspaces.some((w) => w.id === backup.workspaceId));
  for (const backup of backups) {
    if (!usable.includes(backup))
      logWarning(`keeping editor backup of ${backup.path}: its workspace no longer exists`);
  }
  registerBackups(usable);
  for (const backup of usable) {
    if (isShown(backup.workspaceId, backup.path)) continue;
    const workspace = useWorkspaces.getState().workspaces.find((w) => w.id === backup.workspaceId);
    const tab = workspace?.tabs.find((candidate) => candidate.id === workspace.activeTabId);
    const item: PaneItemOf<'editor'> = {
      id: newId(),
      type: 'editor',
      props: { path: backup.path, preview: false },
    };
    if (tab) addItemToPane(tab.id, tab.activePaneId, item);
    else logWarning(`keeping editor backup of ${backup.path}: its workspace has no tab`);
  }
  pushToast({ level: 'info', key: 'editor.restoredBackups', params: { count: usable.length } });
}

/** Items follow files the app renamed or moved (explorer), even when they were never shown. */
function followMovedFiles(): void {
  onFileEvent((event) => {
    if (event.kind !== 'moved') return;
    const { hostIds } = useDocuments.getState();
    const hostId = hostIds[event.workspaceId];
    for (const workspace of useWorkspaces.getState().workspaces) {
      const sameHost =
        workspace.id === event.workspaceId ||
        (hostId !== undefined && hostIds[workspace.id] === hostId);
      if (!sameHost) continue;
      for (const tab of workspace.tabs) {
        for (const item of allItems(tab.layout)) {
          const path = filePathOf(item);
          const next = path === null ? null : movedPath(path, event.from, event.to);
          if (next === null) continue;
          replaceItemProps(item.id, (current) =>
            current.type === 'editor' || current.type === 'preview' || current.type === 'diff'
              ? ({ ...current, props: { ...current.props, path: next } } as PaneItem)
              : current,
          );
        }
      }
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

function withSession(run: (session: EditorSession) => void): () => Promise<void> {
  return async () => {
    const active = activeFileItem();
    if (!active) return;
    const loaded = await loadModel();
    const session = loaded.findSession(active.item.id);
    if (session) run(session);
  };
}

async function openSearch(): Promise<void> {
  const active = activeFileItem();
  let selection = '';
  if (active && (model ?? modelEvaluated))
    selection = (await loadModel()).findSession(active.item.id)?.selectedText() ?? '';
  openSearchItem(selection.includes('\n') ? '' : selection);
}

function registerEditorCommands(): void {
  registerCommandHandlers({
    'search.quickOpen': () => {
      openQuickOpen();
    },
    'search.inWorkspace': openSearch,
    'editor.save': async () => {
      const active = activeFileItem();
      if (!active) return;
      pinItem(active.item.id);
      const loaded = await loadModel();
      await loaded.saveDocument(active.workspace.id, active.path);
    },
    'editor.saveAll': async () => {
      if (!model && !modelEvaluated && Object.keys(useDocuments.getState().backups).length === 0)
        return;
      const loaded = await loadModel();
      await loaded.saveAll();
    },
    'editor.revert': async () => {
      const active = activeFileItem();
      if (!active) return;
      const loaded = await loadModel();
      await loaded.documentOf(active.workspace.id, active.path)?.revert();
    },
    'editor.copyPath': () => {
      const active = activeFileItem();
      if (!active) return;
      bridge.system.writeClipboard(active.path);
      pushToast({ level: 'info', key: 'editor.pathCopied', params: { path: active.path } });
    },
    'editor.revealInFinder': () => {
      const active = activeFileItem();
      if (!active || !capabilitiesFor(active.workspace.kind).revealInFinder) return;
      call(bridge.workspaces.revealInFinder(active.path)).catch((error: unknown) => {
        reportError(
          'notices.openFailed',
          { target: active.path, message: userMessage(error) },
          error,
        );
      });
    },
    'editor.revealInExplorer': () => {
      const active = activeFileItem();
      if (!active) return;
      showRightSidebar();
      revealInExplorer({ workspaceId: active.workspace.id, path: active.path });
    },
    'editor.gotoLine': withSession((session) => {
      session.gotoLine();
    }),
    'editor.toggleWordWrap': () => {
      const value = !useSettings.getState().values['editor.wordWrap'];
      call(bridge.settings.set('editor.wordWrap', value)).catch((error: unknown) => {
        reportError(
          'notices.saveFailed',
          { file: 'settings.json', message: userMessage(error) },
          error,
        );
      });
    },
    'editor.openPreview': () => {
      const item = activeEditorItem();
      if (item && isMarkdown(item.props.path)) togglePreview(item);
    },
    'editor.previewSideBySide': () => {
      const item = activeEditorItem();
      if (!item || !isMarkdown(item.props.path)) return;
      setMarkdownView(item, markdownViewOf(item) === 'split' ? 'source' : 'split');
    },
    'editor.openChanges': () => {
      const active = activeFileItem();
      if (active) openDiff(active.path);
    },
  });
}

/** The focused pane's active item when it is an editor. */
function activeEditorItem(): PaneItemOf<'editor'> | null {
  const location = activeTab();
  const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  return item?.type === 'editor' ? item : null;
}

/** The file of the focused pane's active editor becomes the most recent one. */
function trackRecentFiles(): void {
  useWorkspaces.subscribe((state, previous) => {
    if (
      state.workspaces === previous.workspaces &&
      state.activeWorkspaceId === previous.activeWorkspaceId
    )
      return;
    const location = activeTab(state);
    const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
    const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
    if (location && item?.type === 'editor')
      recordRecentFile(location.workspace.id, item.props.path);
  });
}

export function installEditorRuntime(): void {
  registerEditorCommands();
  for (const type of ['editor', 'preview'] as const)
    registerFindHandler(type, async ({ action, item }) => {
      if (!model && !modelEvaluated) return;
      // Find works on the text: a Markdown preview shows it side by side first.
      if (item.type === 'editor' && markdownViewOf(item) === 'preview') {
        setMarkdownView(item, 'split');
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      (await loadModel()).findSession(item.id)?.find(action);
    });
  registerFindHandler('search', ({ action, paneId }) => {
    if (action === 'find' || action === 'replace') focusInPane(paneId, '.search-view__input');
  });
  trackRecentFiles();
  followMovedFiles();
  restoreBackups().catch((error: unknown) => {
    reportError('editor.readFailed', { name: 'backups', message: userMessage(error) }, error);
  });
}
