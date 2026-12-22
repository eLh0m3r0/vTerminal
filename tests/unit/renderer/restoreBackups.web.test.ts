/**
 * Unsaved buffers found at startup (features/editor/restoreBackups.ts): each is shown somewhere,
 * and one whose workspace is gone is announced and comes back with a folder that contains it.
 */
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import type { DocumentBackup } from '@shared/ipc/services/documents';
import { allItems } from '@shared/layout';
import type * as Editor from '../../../src/renderer/features/editor/store';
import type * as Restore from '../../../src/renderer/features/editor/restoreBackups';
import type * as Ui from '../../../src/renderer/store/ui';
import type * as Store from '../../../src/renderer/store/workspace';

vi.stubGlobal('window', {
  setTimeout,
  clearTimeout,
  addEventListener: () => undefined,
  matchMedia: () => ({ matches: false, addEventListener: () => undefined }),
  vterm: {
    explorer: {},
    documents: {
      host: (id: string) =>
        Promise.resolve({ ok: true, value: { hostId: id === 'remote' ? 'ssh:x' : 'local' } }),
      on: () => () => undefined,
    },
    app: { log: () => undefined },
    state: { save: () => undefined },
  },
  vtermFiles: {},
});

let restore: typeof Restore;
let store: typeof Store;
let ui: typeof Ui;
let editor: typeof Editor;

beforeAll(async () => {
  restore = await import('../../../src/renderer/features/editor/restoreBackups');
  store = await import('../../../src/renderer/store/workspace');
  ui = await import('../../../src/renderer/store/ui');
  editor = await import('../../../src/renderer/features/editor/store');
});

const workspace = (id: string, root: string): Store.Workspace => ({
  id,
  name: id,
  color: 'blue',
  kind: 'local',
  root,
  tabs: [],
  activeTabId: null,
  collapsed: false,
});

const backup = (workspaceId: string, path: string): DocumentBackup =>
  ({ key: `local:${path}`, workspaceId, path, text: 'mine', base: '' }) as DocumentBackup;

const shown = (id: string): string[] =>
  store.useWorkspaces
    .getState()
    .workspaces.filter((w) => w.id === id)
    .flatMap((w) => w.tabs)
    .flatMap((tab) => allItems(tab.layout))
    .flatMap((item) => (item.type === 'editor' ? [item.props.path] : []));

const toasts = (): (string | undefined)[] => ui.useUi.getState().toasts.map((toast) => toast.key);

beforeEach(() => {
  store.useWorkspaces.setState({ workspaces: [], activeWorkspaceId: null });
  ui.useUi.setState({ toasts: [] });
  editor.useDocuments.setState({ docs: {}, backups: {}, hosts: {}, hostIds: {} });
});

it('shows a buffer in a new tab when its workspace has none, without switching to it', async () => {
  store.useWorkspaces.setState({
    workspaces: [workspace('a', '/a'), workspace('b', '/b')],
    activeWorkspaceId: 'a',
  });
  await restore.restoreBackups([backup('b', '/b/x.txt')]);
  expect(shown('b')).toEqual(['/b/x.txt']);
  expect(store.useWorkspaces.getState().activeWorkspaceId).toBe('a');
  expect(toasts()).toEqual(['editor.restoredBackups']);
});

it('says so when no workspace has the file, and restores it once its folder is opened', async () => {
  await restore.restoreBackups([backup('gone', '/a/x.txt')]);
  expect(toasts()).toEqual(['editor.orphanedBackups']);
  expect(ui.useUi.getState().toasts[0]).toMatchObject({
    sticky: true,
    action: { key: 'commands.workspace.openFolder' },
  });
  expect(editor.useDocuments.getState().backups).toEqual({});

  // The same path on another machine is not that file.
  store.useWorkspaces.setState({ workspaces: [workspace('remote', '/a')] });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(shown('remote')).toEqual([]);

  store.useWorkspaces.setState({
    workspaces: [workspace('remote', '/a'), workspace('new', '/a')],
  });
  await vi.waitFor(() => {
    expect(toasts()).toEqual(['editor.restoredBackups']);
  });
  expect(shown('new')).toEqual(['/a/x.txt']);
  expect(editor.useDocuments.getState().backups['local:/a/x.txt']).toMatchObject({
    workspaceId: 'new',
    text: 'mine',
  });
});
