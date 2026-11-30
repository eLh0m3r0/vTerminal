/**
 * Electron wiring of the explorer service: native conflict and delete sheets, native file
 * drags, Finder-compatible clipboard and state.json persistence. (The Trash is `Host.fs.trash`.)
 */
import { statSync } from 'node:fs';
import {
  app,
  clipboard,
  ClipboardItem,
  dialog,
  nativeImage,
  shell,
  type BrowserWindow,
  type NativeImage,
  type WebContents,
} from 'electron';
import type { Translate } from '@shared/i18n';
import type { Host, HostFs } from '@shared/host/types';
import { basename } from '@shared/explorer/paths';
import type { ExplorerState } from '@shared/explorer/state';
import { emitEvent, registerService, type SenderCheck } from '../../ipc/register';
import type { Logger } from '../../log';
import type { PathAccess } from '../access/pathAccess';
import { askOpenProgram } from '../dialogs';
import type { StateStore } from '../state/stateStore';
import {
  FILENAMES_FORMAT,
  filenamesPlist,
  parseFilenamesPlist,
  parseUriList,
  URI_LIST_FORMAT,
} from './clipboardFiles';
import { ExplorerService } from './explorerService';
import type { RootWatchers } from './rootWatchers';
import type { ConflictChoice, ConflictQuestion } from './transfer';

export interface ExplorerWiring {
  readonly window: () => BrowserWindow | null;
  readonly t: () => Translate;
  readonly hostFor: (workspaceId: string) => Host;
  readonly watchers: RootWatchers;
  readonly localFs: HostFs;
  readonly stateStore: StateStore;
  readonly access: PathAccess;
  readonly confirmTrash: () => boolean;
  readonly checkSender: SenderCheck;
  readonly logger: Logger;
}

const CHOICES: readonly ConflictChoice[] = ['replace', 'keepBoth', 'skip', 'stop'];

async function askConflict(
  wiring: ExplorerWiring,
  question: ConflictQuestion,
): Promise<{ choice: ConflictChoice; all: boolean }> {
  const t = wiring.t();
  const window = wiring.window();
  const options = {
    type: 'warning' as const,
    message: t('explorer.conflict.message', { name: question.name, folder: question.folder }),
    detail: question.permanent
      ? t('explorer.conflict.detailRemote')
      : t('explorer.conflict.detailFile'),
    buttons: [
      t('explorer.conflict.replace'),
      t('explorer.conflict.keepBoth'),
      t('explorer.conflict.skip'),
      t('explorer.conflict.stop'),
    ],
    defaultId: 1,
    cancelId: 3,
    ...(question.more
      ? { checkboxLabel: t('explorer.conflict.applyToAll'), checkboxChecked: false }
      : {}),
  };
  const { response, checkboxChecked } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return { choice: CHOICES[response] ?? 'stop', all: checkboxChecked };
}

async function confirmDelete(
  wiring: ExplorerWiring,
  names: readonly string[],
  permanent: boolean,
): Promise<boolean> {
  const t = wiring.t();
  const window = wiring.window();
  const first = names[0] ?? '';
  const message = permanent
    ? names.length === 1
      ? t('explorer.confirm.deleteMessageOne', { name: first })
      : t('explorer.confirm.deleteMessage', { count: names.length })
    : names.length === 1
      ? t('explorer.confirm.trashMessageOne', { name: first })
      : t('explorer.confirm.trashMessage', { count: names.length });
  const options = {
    type: 'warning' as const,
    message,
    detail: permanent ? t('explorer.confirm.deleteDetail') : t('explorer.confirm.trashDetail'),
    buttons: [
      permanent ? t('explorer.confirm.delete') : t('explorer.confirm.trash'),
      t('common.cancel'),
    ],
    defaultId: permanent ? 1 : 0,
    cancelId: 1,
  };
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}

const icons = new Map<string, NativeImage>();

function iconKey(path: string): string {
  try {
    if (statSync(path).isDirectory()) return '/folder';
  } catch {
    // Broken link or vanished: a document icon will do.
  }
  const name = basename(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '/file';
}

function namedIcon(name: string): NativeImage | null {
  const image = nativeImage.createFromNamedImage(name);
  return image.isEmpty() ? null : image.resize({ width: 32, height: 32 });
}

/**
 * The drag image, synchronously: the drag must start while the mouse button is still down, so
 * there is no time to ask Finder for an icon. File-type icons are cached for the next drag.
 */
function dragIcon(paths: readonly string[]): NativeImage {
  const first = paths[0] ?? '/';
  const key = iconKey(first);
  const cached = icons.get(key);
  if (!cached) {
    app
      .getFileIcon(first, { size: 'normal' })
      .then((icon) => {
        icons.set(key, icon);
      })
      .catch(() => undefined);
  }
  if (paths.length > 1) {
    const multiple = namedIcon('NSMultipleDocuments');
    if (multiple) return multiple;
  }
  return (
    cached ??
    namedIcon(key === '/folder' ? 'NSFolder' : 'NSMultipleDocuments') ??
    nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 0x80), { width: 16, height: 16 })
  );
}

async function readClipboardFiles(): Promise<string[]> {
  for (const item of await clipboard.read()) {
    if (item.types.includes(FILENAMES_FORMAT)) {
      const plist = await item.getType(FILENAMES_FORMAT);
      return parseFilenamesPlist(await plist.text());
    }
    if (item.types.includes(URI_LIST_FORMAT)) {
      const list = await item.getType(URI_LIST_FORMAT);
      return parseUriList(await list.text());
    }
  }
  return [];
}

export function registerExplorer(wiring: ExplorerWiring): ExplorerService {
  const { stateStore, logger } = wiring;
  const contents = (): WebContents | null => wiring.window()?.webContents ?? null;
  const service = new ExplorerService({
    hostFor: wiring.hostFor,
    watchers: wiring.watchers,
    access: wiring.access,
    localFs: wiring.localFs,
    localTrash: true,
    pickFolder: async () => {
      const window = wiring.window();
      const options = {
        title: wiring.t()('explorer.download.pickTitle'),
        buttonLabel: wiring.t()('explorer.download.pickButton'),
        properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[],
      };
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    events: {
      changed: (workspaceId, paths) => {
        const target = contents();
        if (target) emitEvent(target, 'explorer', 'changed', workspaceId, paths);
      },
      root: (workspaceId, status) => {
        const target = contents();
        if (target) emitEvent(target, 'explorer', 'root', workspaceId, status);
      },
      git: (workspaceId, snapshot) => {
        const target = contents();
        if (target) emitEvent(target, 'explorer', 'git', workspaceId, snapshot);
      },
      progress: (progress) => {
        const target = contents();
        if (target) emitEvent(target, 'explorer', 'progress', progress);
      },
    },
    askConflict: (question) => askConflict(wiring, question),
    confirmDelete: (names, permanent) => confirmDelete(wiring, names, permanent),
    confirmTrash: wiring.confirmTrash,
    confirmLaunch: (name) => askOpenProgram(wiring.window(), wiring.t(), name),
    openPath: async (path) => {
      const problem = await shell.openPath(path);
      if (problem) throw new Error(problem);
    },
    startDrag: (paths) => {
      const window = wiring.window();
      const first = paths[0];
      if (!window || first === undefined) return;
      try {
        window.webContents.startDrag({ file: first, files: [...paths], icon: dragIcon(paths) });
      } catch (error) {
        logger.error('starting a file drag failed', error);
      }
    },
    writeClipboardFiles: (paths) => {
      clipboard
        .write([
          new ClipboardItem({
            [FILENAMES_FORMAT]: filenamesPlist(paths),
            'text/plain': paths.join('\n'),
          }),
        ])
        .catch((error: unknown) => {
          logger.error('writing files to the clipboard failed', error);
        });
    },
    readClipboardFiles,
    loadState: () => stateStore.current.explorer,
    saveState: (state: ExplorerState) => {
      stateStore.saveUi({ ...stateStore.current, explorer: state });
    },
    logger,
  });
  registerService('explorer', service, wiring.checkSender, logger);
  return service;
}
