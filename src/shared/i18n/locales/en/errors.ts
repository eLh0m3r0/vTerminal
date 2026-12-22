import type { MessageTree } from '../../types';

/**
 * Reasons for failed operations (@shared/errors), phrased to complete sentences such as
 * "Could not save {file}: {message}". The raw technical message is shown as secondary detail.
 */
export default {
  unknown: 'something went wrong',
  region: {
    failed: 'This part of the window could not be shown.',
    close: 'Close',
    retry: 'Try Again',
  },
  window: {
    title: 'Something went wrong',
    body: 'Your terminals keep running. Reload the window to continue where you left off.',
    reload: 'Reload Window',
  },
  detail: 'Details: {detail}',
  codes: {
    'not-found': 'it does not exist (any more)',
    exists: 'an item with that name already exists',
    'not-a-directory': 'it is not a folder',
    'is-a-directory': 'it is a folder',
    'not-empty': 'the folder is not empty',
    'permission-denied': 'permission denied',
    'too-large': 'it is too large',
    timeout: 'it took too long',
    aborted: 'it was cancelled',
    unavailable: 'it is not available right now',
    'invalid-argument': 'this is not possible here',
    'source-changed':
      'it was moved, but what changed in it meanwhile was also kept in the original place',
    io: 'the disk or connection reported an error',
    'invalid-arguments': 'the request was not valid',
    forbidden: 'this is not allowed',
    'outside-workspace': 'it is outside the workspace',
    'unknown-workspace': 'the workspace is no longer open',
    unsupported: 'this is not available for this workspace',
    'no-folder': 'this workspace has no folder',
    'remote-session-ended':
      'it was an SSH session and has ended; reconnect from a workspace of its host',
    'open-failed': 'no app could open it',
    'no-window': 'the window is closed',
    'service-mismatch': 'the session service is from another version of vTerminal',
    'service-unavailable': 'the session service could not be started',
    'invalid-name': 'the name is not valid',
    'invalid-json': 'it is not valid JSON',
    'invalid-theme': 'it is not a theme file vTerminal can read',
    'not-running': 'the process is no longer running',
    'spawn-failed': 'the shell could not be started',
    stopping: 'the session service is shutting down; try again in a moment',
    limit: 'too many terminals are open; close some first',
    internal: 'an internal error occurred',
    'read-only': 'it is read-only',
    'read-only-volume': 'the disk is read-only',
    'no-space': 'the disk is full',
    busy: 'too many files are in use',
    'native-addon-outdated':
      'the native module (vtnative) is missing or out of date; rebuild it with “npm run build” or “npm ci”',
    'native-addon-damaged': 'this installation of vTerminal is damaged; reinstall vTerminal',
  },
} as const satisfies MessageTree;
