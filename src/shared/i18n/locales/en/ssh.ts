import type { MessageTree } from '../../types';

export default {
  badge: 'SSH',
  badgeLabel: 'SSH host {host}: {state}',
  paneDropHint:
    'The files of this workspace are on {host}. Drop files on the file explorer to upload them there.',
  states: {
    disconnected: 'Not connected',
    connecting: 'Connecting…',
    needsAuth: 'Sign-in needed',
    connected: 'Connected',
    lost: 'Connection lost',
  },
  dialog: {
    title: 'Connect to SSH Host',
    hostLabel: 'Host',
    hostPlaceholder: 'Search your SSH config or type user@host:port',
    hostsFrom: 'Hosts from {file}',
    noHosts: 'No hosts in {file}. Type a destination such as user@example.com.',
    noMatches: 'No host in your config matches.',
    useTyped: 'Connect to {text}',
    invalid: {
      empty: 'Enter a host.',
      user: 'The user name contains characters ssh does not accept.',
      host: 'This is not a valid host name or address.',
      port: 'The port must be a number from 1 to 65535.',
    },
    change: 'Change Host',
    connecting: 'Connecting to {host}…',
    connected: 'Connected to {host}',
    sshSays: 'ssh reported:',
    folderLabel: 'Remote folder',
    folderHintSignIn:
      'Enter the full path, for example {example}. It is checked once you are signed in.',
    folderChecking: 'Checking…',
    folderMissing: 'This folder does not exist on {host}.',
    folderIsFile: 'This is a file, not a folder.',
    folderRelative: 'Enter a full path starting with /.',
    folderOk: 'Folder found',
    folderCheckFailed: 'The folder could not be checked: {message}',
    browse: 'Browse…',
    hideBrowser: 'Hide Folders',
    foldersLabel: 'Folders in {path}',
    up: 'Parent Folder',
    loadingFolders: 'Loading folders…',
    noFolders: 'No sub-folders here.',
    foldersFailed: 'The folders could not be listed: {message}',
    add: 'Add Workspace',
    signIn: 'Sign In in Terminal',
    retry: 'Try Again',
    cancel: 'Cancel',
    close: 'Close',
  },
  problems: {
    auth: {
      title: '{host} needs you to sign in',
      body: 'A password, passphrase or one-time code is required. You type it into a terminal — vTerminal never sees or stores it.',
    },
    hostKeyUnknown: {
      title: '{host} is not a known host yet',
      body: 'ssh shows the host’s fingerprint in a terminal. Compare it and confirm it there — vTerminal never accepts host keys on its own.',
    },
    hostKeyChanged: {
      title: 'The host key of {host} has changed',
      body: 'This can mean the connection is being intercepted, so vTerminal does not connect. If you expected the change, remove the old key yourself (ssh-keygen -R) and try again.',
    },
    unreachable: {
      title: '{host} cannot be reached',
      body: 'Check the host name, your network and VPN, then try again.',
    },
    other: {
      title: 'Could not connect to {host}',
      body: 'Try again, or sign in in a terminal to see what ssh needs.',
    },
  },
  terminal: {
    missingRoot:
      'vTerminal: the folder {path} does not exist on this host; starting in your home folder.',
    runMissingFolder:
      'vTerminal: the folder {path} does not exist on this host; the saved command was not run.',
    tmuxMissing: 'vTerminal: tmux is not installed on this host; starting a plain shell.',
    lost: 'Connection lost',
    ended: 'Remote session ended with code {code}',
    endedSignal: 'Connection ended by signal {signal}',
    reconnect: 'Reconnect',
    reconnecting: 'Reconnecting in {seconds} s…',
    reconnectNow: 'Reconnect Now',
    cancelReconnect: 'Stop',
    gaveUp: 'Automatic reconnect stopped after {count} attempts.',
    dropHint: 'This terminal runs on {host}. Drop files on the file explorer to upload them there.',
  },
  explorer: {
    title: 'Not connected to {host}',
    lost: 'The connection to {host} was lost',
    body: 'The files of this workspace appear as soon as the connection is up.',
    connect: 'Connect',
    connecting: 'Connecting to {host}…',
    signInHint:
      'Sign in in the terminal that just opened. The files appear automatically once you are connected.',
    connected: 'Connected to {host}',
    refreshShort: 'Remote folders do not update live',
    refreshNote:
      'Remote folders do not update live. They refresh when you return to the window, after your own changes, or with Refresh.',
  },
  menu: {
    add: 'Add Workspace',
    openFolder: 'Open Folder…',
    connectHost: 'Connect to SSH Host…',
    connect: 'Connect',
    signIn: 'Sign In in Terminal',
    disconnect: 'Disconnect',
    tmux: 'Keep Remote Sessions Alive with tmux',
  },
  disconnect: {
    message: 'Disconnect from {host}?',
    detail: 'Terminals on this host end. With tmux enabled, their remote sessions keep running.',
    confirm: 'Disconnect',
    cancel: 'Cancel',
  },
  status: {
    label: 'SSH connection to {host}: {state}',
    text: '{host} · {state}',
  },
  remote: {
    gitMissing: 'Git is not installed on {host}, so files show no Git status.',
    rgMissing:
      'ripgrep is not installed on {host}; searching with grep (slower, at most {limit} results).',
    filesCapped: 'Quick open lists the first {limit} files on {host}.',
    findFallback:
      'ripgrep is not installed on {host}; quick open lists files with find (ignore files are not honoured).',
  },
} as const satisfies MessageTree;
