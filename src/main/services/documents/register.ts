/**
 * Wires the documents and search services into Electron (IPC handlers, native sheets, file
 * protocol). Called once from main/index.ts after `ready`.
 */
import { app, dialog, shell, type BrowserWindow, type WebContents } from 'electron';
import type { Translate } from '@shared/i18n';
import type { Host } from '@shared/host/types';
import type { OverwriteChoice, SaveChoice } from '@shared/ipc/services/documents';
import { emitEvent, IpcError, registerService, type SenderCheck } from '../../ipc/register';
import type { Logger } from '../../log';
import { openWithDefaultApp } from '../access/launchable';
import type { PathAccess } from '../access/pathAccess';
import { askOpenProgram } from '../dialogs';
import type { RootWatchers } from '../fs/rootWatchers';
import { helperEnv } from '../hosts/localHost';
import { bundledRgPath } from '../search/ripgrep';
import { SearchService } from '../search/searchService';
import { DocumentService } from './documentService';
import { serveFileProtocol } from './fileProtocol';

export interface EditorServicesOptions {
  readonly hostFor: (workspaceId: string) => Host;
  readonly localHost: Host;
  /** Which paths documents, images and searches may touch (ARCHITECTURE.md "Path access"). */
  readonly access: PathAccess;
  /** Shared per-root watchers (quick-open file lists). */
  readonly watchers: RootWatchers;
  readonly backupsDir: string;
  readonly logger: Logger;
  readonly checkSender: SenderCheck;
  readonly window: () => BrowserWindow | null;
  readonly t: () => Translate;
}

export interface EditorServices {
  readonly documents: DocumentService;
  readonly search: SearchService;
  dispose(): void;
}

async function askSave(
  window: BrowserWindow,
  t: Translate,
  names: readonly string[],
): Promise<SaveChoice> {
  const [first] = names;
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message:
      names.length === 1 && first !== undefined
        ? t('editor.saveChanges.message', { name: first })
        : t('editor.saveChanges.messageMany', { count: names.length }),
    detail: t('editor.saveChanges.detail'),
    buttons: [
      t('editor.saveChanges.save'),
      t('editor.saveChanges.discard'),
      t('editor.saveChanges.cancel'),
    ],
    defaultId: 0,
    cancelId: 2,
  });
  return response === 0 ? 'save' : response === 1 ? 'discard' : 'cancel';
}

async function askOverwrite(
  window: BrowserWindow,
  t: Translate,
  name: string,
): Promise<OverwriteChoice> {
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message: t('editor.overwrite.message', { name }),
    detail: t('editor.overwrite.detail'),
    buttons: [
      t('editor.overwrite.overwrite'),
      t('editor.overwrite.compare'),
      t('editor.overwrite.cancel'),
    ],
    defaultId: 2,
    cancelId: 2,
  });
  return response === 0 ? 'overwrite' : response === 1 ? 'compare' : 'cancel';
}

export function registerEditorServices(options: EditorServicesOptions): EditorServices {
  const { hostFor, logger, checkSender, access } = options;
  const contents = (): WebContents | null => {
    const window = options.window();
    return window && !window.isDestroyed() ? window.webContents : null;
  };
  const requireWindow = (): BrowserWindow => {
    const window = options.window();
    if (!window || window.isDestroyed()) throw new IpcError('no-window', 'no window');
    return window;
  };

  const documents = new DocumentService({
    hostFor,
    backupsDir: options.backupsDir,
    logger,
    emitChanged: (hostId, path) => {
      const target = contents();
      if (target) emitEvent(target, 'documents', 'changed', hostId, path);
    },
  });

  const rgPath = bundledRgPath();
  logger.info('search: ripgrep', { path: rgPath, packaged: app.isPackaged });
  const search = new SearchService({
    rgPath,
    localHost: options.localHost,
    env: () => helperEnv(process.env),
    logger,
    watchers: options.watchers,
    sink: {
      results: (id, files) => {
        const target = contents();
        if (target) emitEvent(target, 'search', 'results', id, files);
      },
      done: (id, summary) => {
        const target = contents();
        if (target) emitEvent(target, 'search', 'done', id, summary);
      },
      filesChanged: (root) => {
        const target = contents();
        if (target) emitEvent(target, 'search', 'filesChanged', root);
      },
    },
  });

  registerService(
    'documents',
    {
      host: (workspaceId) => documents.host(workspaceId),
      read: (workspaceId, path, { allowLarge }) => {
        access.readable(workspaceId, path);
        return documents.read(workspaceId, path, allowLarge);
      },
      write: (workspaceId, path, text, format) => {
        access.readable(workspaceId, path);
        return documents.write(workspaceId, path, text, format);
      },
      readBytes: (workspaceId, path) => {
        access.readable(workspaceId, path);
        return documents.readBytes(workspaceId, path);
      },
      // Only booleans (regular file or not) for terminal link hovers: allowed for any path.
      filesExist: (workspaceId, paths) => documents.filesExist(workspaceId, paths),
      openLink: (workspaceId, path) => access.grantLink(workspaceId, path),
      head: (workspaceId, path) => {
        access.readable(workspaceId, path);
        return documents.head(workspaceId, path);
      },
      watch: async (entries) => {
        await documents.watch(
          entries.filter(({ workspaceId, path }) => access.isReadable(workspaceId, path)),
        );
        return null;
      },
      openWithDefaultApp: async (workspaceId, path) => {
        access.readable(workspaceId, path);
        const host = hostFor(workspaceId);
        if (!host.capabilities.openWithDefaultApp)
          throw new IpcError('unsupported', 'cannot open files of this workspace locally');
        await openWithDefaultApp(host.fs, path, {
          confirmLaunch: (name) => askOpenProgram(options.window(), options.t(), name),
          openPath: async (target) => {
            const problem = await shell.openPath(target);
            if (problem) throw new IpcError('open-failed', problem);
          },
        });
        return null;
      },
      askSave: (names) => askSave(requireWindow(), options.t(), names),
      askOverwrite: (name) => askOverwrite(requireWindow(), options.t(), name),
      listBackups: () => {
        // Backups were only stored for paths the document could use (below), so their files
        // stay usable after a restart.
        const backups = documents.listBackups();
        for (const backup of backups) {
          try {
            access.grant(hostFor(backup.workspaceId).id, backup.path);
          } catch {
            // Workspace closed since: its backup is offered, but grants nothing.
          }
        }
        return backups;
      },
      saveBackup: (backup) => {
        if (!access.isReadable(backup.workspaceId, backup.path)) {
          logger.warn('refused a backup for a path outside the workspace');
          return;
        }
        documents.saveBackup(backup);
      },
      deleteBackup: (key) => {
        documents.deleteBackup(key);
      },
    },
    checkSender,
    logger,
  );

  registerService(
    'search',
    {
      start: (searchId, workspaceId, root, query) => {
        access.inside(workspaceId, root);
        search.start(searchId, hostFor(workspaceId), root, query);
        return null;
      },
      cancel: (searchId) => {
        search.cancel(searchId);
      },
      listFiles: (workspaceId, root) => {
        access.inside(workspaceId, root);
        return search.listFiles(hostFor(workspaceId), root);
      },
    },
    checkSender,
    logger,
  );

  serveFileProtocol(
    hostFor,
    (workspaceId, path) => access.isImageReadable(workspaceId, path),
    logger,
  );

  return {
    documents,
    search,
    dispose: () => {
      documents.dispose();
      search.dispose();
    },
  };
}
