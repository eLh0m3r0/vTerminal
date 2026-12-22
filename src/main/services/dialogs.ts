import { dialog, type BrowserWindow } from 'electron';
import type { Translate } from '@shared/i18n';
import type {
  ClipboardWriteChoice,
  ClipboardWriteRequest,
  ConfirmRequest,
} from '@shared/ipc/services/dialogs';

/** Native confirmation sheets with localised text. Resolves true when the user confirmed. */
export async function confirmDialog(
  window: BrowserWindow,
  t: Translate,
  request: ConfirmRequest,
): Promise<boolean> {
  const text = (() => {
    switch (request.kind) {
      case 'closeRunning':
        return {
          message: t('sessions.closeRunning.message', { process: request.process }),
          detail: t('sessions.closeRunning.detail'),
          confirm: t('sessions.closeRunning.confirm'),
          cancel: t('sessions.closeRunning.cancel'),
        };
      case 'closeWorkspace':
        return {
          message: t('sessions.closeWorkspace.message', { name: request.name }),
          detail: t('sessions.closeWorkspace.detail'),
          confirm: t('sessions.closeWorkspace.confirm'),
          cancel: t('sessions.closeWorkspace.cancel'),
        };
      case 'disconnectSsh':
        return {
          message: t('ssh.disconnect.message', { host: request.host }),
          detail: t('ssh.disconnect.detail'),
          confirm: t('ssh.disconnect.confirm'),
          cancel: t('ssh.disconnect.cancel'),
        };
      case 'multilinePaste':
        return {
          message: t('terminal.paste.title'),
          detail: t('terminal.paste.message', { count: request.lines }),
          confirm: t('terminal.paste.confirm'),
          cancel: t('common.cancel'),
        };
      case 'pasteRuns':
        return {
          message: t('terminal.paste.runsTitle'),
          detail: t('terminal.paste.runsMessage'),
          confirm: t('terminal.paste.confirm'),
          cancel: t('common.cancel'),
        };
      case 'deleteTheme':
        return {
          message: t('settings.themes.deleteConfirm', { name: request.name }),
          detail: t('settings.themes.deleteDetail'),
          confirm: t('settings.themes.delete'),
          cancel: t('common.cancel'),
        };
      case 'resetKeybindings':
        return {
          message: t('settings.keybindingsPanel.resetAllConfirm'),
          detail: t('settings.keybindingsPanel.resetAllDetail'),
          confirm: t('settings.keybindingsPanel.resetAll'),
          cancel: t('common.cancel'),
        };
      case 'broadRoot':
        return {
          message:
            request.host !== undefined
              ? t('workspaces.broadRoot.messageRemote', { host: request.host })
              : t('workspaces.broadRoot.message', { path: request.path }),
          detail: `${t(`workspaces.broadRoot.reason.${request.reason}`, { path: request.path })} ${t('workspaces.broadRoot.detail')}`,
          confirm: t('workspaces.broadRoot.confirm'),
          cancel: t('common.cancel'),
          // The safe answer is the default one.
          defaultCancel: true,
        };
    }
  })();
  const safe = 'defaultCancel' in text && text.defaultCancel;
  const { response } = await dialog.showMessageBox(window, {
    type: 'warning',
    message: text.message,
    detail: text.detail,
    buttons: [text.confirm, text.cancel],
    defaultId: safe ? 1 : 0,
    cancelId: 1,
  });
  return response === 0;
}

/** Reload Window while explorer transfers run (review round 3, N21): stop them, or keep going. */
export async function askStopJobs(
  window: BrowserWindow | null,
  t: Translate,
  count: number,
  next: 'reload' | 'quit' | 'update',
): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    message: t('explorer.stopJobs.message', { count }),
    detail: t(
      next === 'reload' ? 'explorer.stopJobs.reloadDetail' : 'explorer.stopJobs.quitDetail',
    ),
    buttons: [t(`explorer.stopJobs.${next}`), t('explorer.stopJobs.cancel')],
    // The safe answer (keep the transfers) is the default one.
    defaultId: 1,
    cancelId: 1,
  };
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}

export type QuitChoice = 'keep' | 'end' | 'cancel';

export async function askQuitBehaviour(
  window: BrowserWindow | null,
  t: Translate,
): Promise<QuitChoice> {
  const options = {
    type: 'question' as const,
    message: t('sessions.quit.message'),
    detail: t('sessions.quit.detail'),
    buttons: [t('sessions.quit.keep'), t('sessions.quit.end'), t('sessions.quit.cancel')],
    defaultId: 0,
    cancelId: 2,
  };
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return response === 0 ? 'keep' : response === 1 ? 'end' : 'cancel';
}

/**
 * The question about a running session service of another version. Another *build* (after an
 * app update) or a moved app still works for the running programs: "Not Now" is the default and
 * the cancel answer, so neither Enter nor Escape ends them. Another *protocol* cannot be used at
 * all — "Not Now" leaves no terminal working — so there the restart stays the default.
 */
export function restartServiceOptions(
  t: Translate,
  reason: 'protocol' | 'build' | 'moved',
): {
  type: 'warning';
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
} {
  const message = {
    protocol: t('sessions.service.mismatch'),
    build: t('sessions.service.outdated'),
    moved: t('sessions.service.moved'),
  }[reason];
  return {
    type: 'warning',
    message,
    detail: t(
      reason === 'protocol' ? 'sessions.service.mismatchDetail' : 'sessions.service.restartDetail',
    ),
    buttons: [t('sessions.service.restart'), t('sessions.service.cancel')],
    defaultId: reason === 'protocol' ? 0 : 1,
    cancelId: 1,
  };
}

export async function askRestartService(
  window: BrowserWindow | null,
  t: Translate,
  reason: 'protocol' | 'build' | 'moved' = 'protocol',
): Promise<boolean> {
  const options = restartServiceOptions(t, reason);
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}

/** Before "Open with Default App" on something that may run code (access/launchable.ts). */
export async function askOpenProgram(
  window: BrowserWindow | null,
  t: Translate,
  name: string,
): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    message: t('access.launch.message', { name }),
    detail: t('access.launch.detail'),
    buttons: [t('access.launch.open'), t('common.cancel')],
    defaultId: 1,
    cancelId: 1,
  };
  const { response } = window
    ? await dialog.showMessageBox(window, options)
    : await dialog.showMessageBox(options);
  return response === 0;
}

/** OSC 52 with `terminal.clipboardWrite: ask`: shows what would be copied. */
export async function askClipboardWrite(
  window: BrowserWindow,
  t: Translate,
  request: ClipboardWriteRequest,
): Promise<ClipboardWriteChoice> {
  const { response } = await dialog.showMessageBox(window, {
    type: 'question',
    message: t('terminal.clipboardWrite.message'),
    detail: t('terminal.clipboardWrite.detail', { count: request.chars, preview: request.preview }),
    buttons: [
      t('terminal.clipboardWrite.allow'),
      t('terminal.clipboardWrite.always'),
      t('terminal.clipboardWrite.deny'),
    ],
    defaultId: 2,
    cancelId: 2,
  });
  return response === 0 ? 'once' : response === 1 ? 'always' : 'deny';
}
