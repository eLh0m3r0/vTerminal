import { plural, type MessageTree } from '../../types';

export default {
  quit: {
    message: 'Keep terminal sessions running after quitting?',
    detail:
      'Running sessions continue in the background and reappear when you open vTerminal again.',
    keep: 'Keep Running',
    end: 'End All Sessions',
    cancel: 'Cancel',
  },
  closeRunning: {
    message: '“{process}” is still running',
    detail: 'Closing ends the process.',
    confirm: 'Close',
    cancel: 'Cancel',
  },
  closeWorkspace: {
    message: 'Close workspace “{name}”?',
    detail: 'All of its terminal sessions will be ended.',
    confirm: 'Close Workspace',
    cancel: 'Cancel',
  },
  recovered: {
    workspace: 'Recovered sessions',
    workspaceRemote: 'Recovered sessions on {host}',
    message: plural({
      one: '{count} running session was not shown in any workspace. It is now in the workspace “{name}”.',
      other:
        '{count} running sessions were not shown in any workspace. They are now in the workspace “{name}”.',
    }),
    show: 'Show',
    remoteFolder: 'remote session',
    detail: 'Terminals without a folder',
    remoteEnded:
      'This SSH session has ended. vTerminal does not know its host, so it cannot be restarted here — open an SSH workspace for that host to connect again.',
  },
  service: {
    unavailable: 'The session service is not reachable: {message}',
    lost: 'The session service stopped unexpectedly. Terminals are being restored.',
    mismatch: 'The running session service is from a different version of vTerminal.',
    mismatchDetail: 'Restarting it ends all running sessions.',
    outdated:
      'The running session service was started by another build of vTerminal (for example before an update), so fixes in this version do not apply to it yet.',
    moved:
      'The session service is running from a copy of vTerminal that has been moved or deleted. New terminals cannot start until it is restarted.',
    restartDetail:
      'Restarting it saves every terminal and brings it back in a new shell: the screen and history stay, programs running in the terminals end. Not Now keeps the running service until vTerminal quits.',
    restart: 'Restart Session Service',
    cancel: 'Not Now',
  },
} as const satisfies MessageTree;
