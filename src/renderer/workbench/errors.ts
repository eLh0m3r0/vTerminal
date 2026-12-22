/**
 * Turning anything thrown into what the UI shows: a localised reason by error code
 * (@shared/errors) as the message, the raw text (English, technical) only as secondary detail.
 */
import { errorInfo, errorMessageKey } from '@shared/errors';
import type { Notice } from '@shared/ipc/services/app';
import { t } from '../i18n';
import { bridge } from '../ipc';
import type { Toast } from '../store/ui';

/** Localised reason, for `{message}` in sentences like "Could not save {file}: {message}". */
export function userMessage(error: unknown): string {
  return t(errorMessageKey(errorInfo(error).code));
}

/** The raw message (secondary text, logs). */
export function errorDetail(error: unknown): string {
  return errorInfo(error).message;
}

/** A main-process notice as a toast: its error becomes `{message}` (localised) + detail. */
export function noticeToast(notice: Notice): Toast {
  const { error, action, ...rest } = notice;
  // A notice's button runs a main command ("Restart to Update").
  const toast: Toast = action
    ? {
        ...rest,
        action: {
          key: action.key,
          run: () => {
            void bridge.app.runCommand(action.command);
          },
        },
      }
    : rest;
  if (!error) return toast;
  return {
    ...toast,
    params: { ...notice.params, message: t(errorMessageKey(error.code)) },
    detail: error.message,
  };
}
