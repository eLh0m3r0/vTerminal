import type { MessageKey, MessageParams } from '@shared/i18n';
import { bridge, errorMessage } from '../ipc';
import { pushToast } from '../store/ui';
import { errorDetail } from './errors';

function describe(message: string, error: unknown): string {
  if (error === undefined) return message;
  return `${message}: ${error instanceof Error ? (error.stack ?? error.message) : errorMessage(error)}`;
}

/** Writes a diagnostic to the local main-process log. */
export function logWarning(message: string, error?: unknown): void {
  bridge.app.log('warn', describe(message, error));
}

/**
 * Shows a plain-language toast (pass `message: userMessage(error)` for the reason) with the raw
 * error as secondary detail, and logs the underlying error locally (nothing is swallowed).
 */
export function reportError(key: MessageKey, params: MessageParams, error?: unknown): void {
  pushToast({
    level: 'error',
    key,
    params,
    ...(error !== undefined ? { detail: errorDetail(error) } : {}),
  });
  bridge.app.log('error', describe(key, error));
}
