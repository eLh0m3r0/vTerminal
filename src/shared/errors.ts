/**
 * Errors shown to people: a localised reason chosen by error code (`errors.codes.*`, phrased to
 * fit "Could not save {file}: {message}"), with the raw message — English, from Node, ssh, git
 * or pdf.js — kept only as secondary detail (and in the log). Codes are those of `IpcError`,
 * `HostError` and Node's errno codes.
 */
import type { MessageKey } from './i18n';

export interface ErrorInfo {
  readonly code?: string;
  readonly message: string;
}

const CODE_KEYS: Readonly<Record<string, MessageKey>> = {
  // HostError
  'not-found': 'errors.codes.not-found',
  exists: 'errors.codes.exists',
  'not-a-directory': 'errors.codes.not-a-directory',
  'is-a-directory': 'errors.codes.is-a-directory',
  'not-empty': 'errors.codes.not-empty',
  'permission-denied': 'errors.codes.permission-denied',
  'read-only': 'errors.codes.read-only',
  'too-large': 'errors.codes.too-large',
  timeout: 'errors.codes.timeout',
  aborted: 'errors.codes.aborted',
  unavailable: 'errors.codes.unavailable',
  'invalid-argument': 'errors.codes.invalid-argument',
  'source-changed': 'errors.codes.source-changed',
  io: 'errors.codes.io',
  // IpcError
  'invalid-arguments': 'errors.codes.invalid-arguments',
  forbidden: 'errors.codes.forbidden',
  'outside-workspace': 'errors.codes.outside-workspace',
  'unknown-workspace': 'errors.codes.unknown-workspace',
  unsupported: 'errors.codes.unsupported',
  'no-folder': 'errors.codes.no-folder',
  'remote-session-ended': 'errors.codes.remote-session-ended',
  'open-failed': 'errors.codes.open-failed',
  'no-window': 'errors.codes.no-window',
  'service-mismatch': 'errors.codes.service-mismatch',
  'service-unavailable': 'errors.codes.service-unavailable',
  'invalid-name': 'errors.codes.invalid-name',
  'invalid-json': 'errors.codes.invalid-json',
  'invalid-theme': 'errors.codes.invalid-theme',
  // Session daemon (DaemonRequestError, protocol ERROR_CODES)
  'bad-request': 'errors.codes.invalid-arguments',
  'not-running': 'errors.codes.not-running',
  'spawn-failed': 'errors.codes.spawn-failed',
  protocol: 'errors.codes.service-mismatch',
  stopping: 'errors.codes.stopping',
  limit: 'errors.codes.limit',
  internal: 'errors.codes.internal',
  // Unusable vtnative addon (src/daemon/native.ts NativeAddonError)
  'native-addon-outdated': 'errors.codes.native-addon-outdated',
  'native-addon-damaged': 'errors.codes.native-addon-damaged',
  // Node errno codes (main-process file operations)
  ENOENT: 'errors.codes.not-found',
  EEXIST: 'errors.codes.exists',
  ENOTDIR: 'errors.codes.not-a-directory',
  EISDIR: 'errors.codes.is-a-directory',
  ENOTEMPTY: 'errors.codes.not-empty',
  EACCES: 'errors.codes.permission-denied',
  EPERM: 'errors.codes.permission-denied',
  EROFS: 'errors.codes.read-only-volume',
  ENOSPC: 'errors.codes.no-space',
  EDQUOT: 'errors.codes.no-space',
  EIO: 'errors.codes.io',
  ETIMEDOUT: 'errors.codes.timeout',
  EMFILE: 'errors.codes.busy',
  EBUSY: 'errors.codes.busy',
};

/** The localised reason for a code; unknown codes get the generic one. */
export function errorMessageKey(code: string | undefined): MessageKey {
  return (code !== undefined ? CODE_KEYS[code] : undefined) ?? 'errors.unknown';
}

export function hasKnownCode(code: string | undefined): boolean {
  return code !== undefined && Object.hasOwn(CODE_KEYS, code);
}

/** Code (when the error carries a string `code`) and raw message of anything thrown. */
export function errorInfo(error: unknown): ErrorInfo {
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined;
  const message = error instanceof Error ? error.message : String(error);
  return code !== undefined ? { code, message } : { message };
}
