/**
 * Layout of the app data directory (`VTERM_HOME`, default ~/Library/Application Support/vTerminal).
 * Pure string helpers so main, daemon and tests agree on every path.
 */
export interface HomeLayout {
  readonly home: string;
  /** 0700 directory holding the daemon socket. */
  readonly runDir: string;
  /** 0600 unix socket of vtermd. */
  readonly socket: string;
  /** Daemon snapshots, one `<sessionId>.json` per session. */
  readonly sessionsDir: string;
  readonly logsDir: string;
  readonly daemonLog: string;
  readonly mainLog: string;
  readonly settingsFile: string;
  readonly stateFile: string;
  /** Hot-exit buffers (editor track). */
  readonly backupsDir: string;
  /** Chromium profile data (userData), kept out of the top level. */
  readonly chromiumDir: string;
}

/** macOS limits sun_path to 104 bytes including the terminating NUL. */
export const MAX_SOCKET_PATH_BYTES = 103;

export function homeLayout(home: string): HomeLayout {
  const base = home.endsWith('/') && home.length > 1 ? home.slice(0, -1) : home;
  const logsDir = `${base}/logs`;
  const runDir = `${base}/run`;
  return {
    home: base,
    runDir,
    socket: `${runDir}/vtermd.sock`,
    sessionsDir: `${base}/sessions`,
    logsDir,
    daemonLog: `${logsDir}/vtermd.log`,
    mainLog: `${logsDir}/main.log`,
    settingsFile: `${base}/settings.json`,
    stateFile: `${base}/state.json`,
    backupsDir: `${base}/backups`,
    chromiumDir: `${base}/Chromium`,
  };
}
