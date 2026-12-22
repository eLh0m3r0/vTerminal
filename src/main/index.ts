import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { userInfo } from 'node:os';
import { inspectLocalFolder } from './services/workspaceRoots';
import { join, resolve } from 'node:path';
import {
  app,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  powerMonitor,
  shell,
  type BrowserWindow,
} from 'electron';
import { effectiveKeybindings, getCommand } from '@shared/commands';
import type { Host } from '@shared/host/types';
import type { Translator } from '@shared/i18n';
import { errorInfo } from '@shared/errors';
import { FILES_GRANT_CHANNEL } from '@shared/ipc/contract';
import { homeLayout } from '@shared/protocol/paths';
import { canonicalPathProblem } from '@shared/schema';
import {
  APP_ENTRY_URL,
  APP_ORIGIN,
  isExternalUrlAllowed,
  type RequestPolicy,
} from '@shared/security/requests';
import type { OpenSessionResult } from '@shared/ipc/services/sessions';
import type { Settings } from '@shared/settings';
import { buildTerminalEnv, posixLocaleFor, type TerminalEnvOptions } from '@shared/terminal/env';
import { themeForSettings } from '@shared/settings/theme';
// Main knows every built-in theme from the start (window background, theme files).
import '@shared/themes/catalog';
import { connectDaemon, ensureDaemon } from '../daemon/launch';
import { loadNative, type NativeApi } from '../daemon/native';
import { mainTranslator } from './i18n';
import { createSenderCheck, emitEvent, IpcError, registerService } from './ipc/register';
import { createFileLogger } from './log';
import { buildMenuTemplate } from './menu/template';
import { NoticeCenter } from './notices';
import { appResources, resolveHome } from './paths';
import {
  applyChromiumSwitches,
  installSecurityHandlers,
  registerAppScheme,
  sandboxDisabledSwitch,
  serveAppProtocol,
} from './security';
import { GrantStore } from './services/access/grants';
import { PathAccess } from './services/access/pathAccess';
import { browseTerminalFolder } from './services/access/terminalFolder';
import { createAgentRuntime } from './services/agents/runtime';
import { UsageService, usageFolders } from './services/usage';
import {
  bridgeStatus,
  installBridge,
  refreshInstalledHook,
  uninstallBridge,
  type BridgePaths,
} from './services/usage/bridge';
import { createAppearanceRuntime } from './services/appearance/appearanceRuntime';
import { popupContextMenu } from './services/contextMenu';
import type { ExplorerService } from './services/fs/explorerService';
import { registerExplorer } from './services/fs/register';
import { RootWatchers } from './services/fs/rootWatchers';
import {
  askClipboardWrite,
  askQuitBehaviour,
  askStopJobs,
  askRestartService,
  confirmDialog,
} from './services/dialogs';
import { registerEditorServices, type EditorServices } from './services/documents/register';
import { installFileMetadata } from './services/hosts/fileMetadata';
import { helperEnv, LocalHost } from './services/hosts/localHost';
import { swapNotice, SwapJournal } from './services/hosts/swapJournal';
import { daemonBuildId } from './services/sessions/daemonBuild';
import { SessionService } from './services/sessions/sessionService';
import { classifyRecoveredSession, SessionOrigins } from './services/sessions/origins';
import { assertStartable } from './services/sessions/startable';
import { SettingsStore } from './services/settings/settingsStore';
import { sshConfigLocation } from './services/ssh/config';
import { prepareControlDirectory } from './services/ssh/controlDir';
import { SshService } from './services/ssh/service';
import { StateStore } from './services/state/stateStore';
import { UpdateController } from './services/updates/controller';
import { loadElectronUpdater, updateAvailability } from './services/updates/electronUpdater';
import { testSeams } from './testSeams';
import { nativeFileMetadata, systemTrash } from './systemTrash';
import { createMainWindow } from './window';

const startedAt = performance.now();

// ---------------------------------------------------------------------------------------------
// Before `ready`: data directory, Chromium profile location, single instance, hardening switches.
// ---------------------------------------------------------------------------------------------
const home = resolveHome();
const layout = homeLayout(home.home);
const logger = createFileLogger(layout.mainLog);
app.setPath('userData', layout.chromiumDir);
app.setPath('sessionData', layout.chromiumDir);
app.setPath('crashDumps', join(layout.chromiumDir, 'Crashpad'));
app.setAppLogsPath(layout.logsDir);

const disabledSandbox = sandboxDisabledSwitch();
if (disabledSandbox) {
  logger.error(`refusing to start with --${disabledSandbox}`);
  dialog.showErrorBox('vTerminal', `--${disabledSandbox}`);
  app.exit(1);
}

/** Folders opened with the app before the window exists (argv, Dock drop, `open -a`). */
const pendingFolders: string[] = [];
/** The renderer took the pending folders and listens for `openFolder` events itself. */
let folderListener = false;

function folderArgument(argv: readonly string[], cwd: string): string | null {
  // In development Electron is started as `electron <app dir>`; that argument is not a folder to open.
  const appPath = app.isPackaged ? null : app.getAppPath();
  for (const arg of argv.slice(1).reverse()) {
    if (arg.startsWith('-')) continue;
    const path = resolve(cwd, arg);
    if (path === appPath) continue;
    try {
      if (statSync(path).isDirectory()) return realpathSync(path);
    } catch {
      // Not a path; keep looking.
    }
  }
  return null;
}

if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

applyChromiumSwitches();
registerAppScheme();

const resources = appResources();
const seams = testSeams(process.env, app.isPackaged);
const nativeAddon = seams.nativeAddon ?? resources.nativeAddon;
// Test seam: an invisible E2E app has no Dock icon and is not in ⌘-Tab.
if (seams.hiddenWindow) app.dock?.hide();
const notices = new NoticeCenter();
const settingsStore = new SettingsStore({
  file: layout.settingsFile,
  logger,
  notify: (n) => notices.push(n),
});
// Host, folder and tmux of every SSH session, so a recovered one stays on its host.
const sessionOrigins = new SessionOrigins(join(layout.home, 'session-origins.json'), logger);
sessionOrigins.load();

const stateStore = new StateStore({
  file: layout.stateFile,
  logger,
  notify: (n) => notices.push(n),
  // A version-1 "Recovered sessions" workspace: what each terminal was, from its recorded SSH
  // origin or the program its snapshot names (unknown: kept, never restarted).
  classifyRecovered: (sessionId) =>
    classifyRecoveredSession(sessionId, sessionOrigins, layout.sessionsDir),
});
settingsStore.load();
stateStore.load();

let translator: Translator = createTranslatorFor(settingsStore.values);
function createTranslatorFor(settings: Settings): Translator {
  return mainTranslator(settings.language);
}

let mainWindow: BrowserWindow | null = null;
let quitDecided = false;
let lastSettings: Settings = settingsStore.values;

// Automatic updates (SPEC §9a): packaged release builds only; electron-updater loads lazily.
let updateMenuReady = false;
const updates = new UpdateController({
  version: app.getVersion(),
  unavailable: updateAvailability(app.isPackaged, process.resourcesPath),
  // VTERM_NO_UPDATE_CHECK=1 (tests, managed Macs) turns the automatic checks off for good.
  automatic: () =>
    settingsStore.values['updates.automatic'] && process.env.VTERM_NO_UPDATE_CHECK !== '1',
  loadBackend: (events) => loadElectronUpdater(logger, events),
  changed: (status) => {
    if (mainWindow) emitEvent(mainWindow.webContents, 'updates', 'changed', status);
    // The app menu offers "Restart to Update" instead of "Check for Updates…" while one is ready.
    if ((status.state.kind === 'ready') !== updateMenuReady) {
      updateMenuReady = status.state.kind === 'ready';
      rebuildMenu();
    }
  },
  notify: (notice) => {
    notices.push(notice);
  },
  beforeRestart: () => prepareUpdateRestart(),
  logger,
});

const agents = createAgentRuntime({
  settings: () => settingsStore.values,
  translator: () => translator,
  state: () => stateStore.current,
  window: () => mainWindow,
  hiddenWindow: seams.hiddenWindow,
  logger,
});

// Claude Code / Codex usage: reads their local logs only while the status item is visible.
const usage = new UsageService({
  ...usageFolders(process.env),
  limitsFile: join(layout.home, 'usage', 'claude-limits.json'),
  settings: () => ({
    enabled: settingsStore.values['usage.enabled'],
    claude: settingsStore.values['usage.claude'],
    codex: settingsStore.values['usage.codex'],
  }),
  emit: (summary) => {
    if (mainWindow) emitEvent(mainWindow.webContents, 'usage', 'changed', summary);
  },
  logger,
});

function bridgePaths(): BridgePaths {
  return {
    configFile: join(usageFolders(process.env).claudeConfigDir, 'settings.json'),
    usageDir: join(layout.home, 'usage'),
    hookSource: resources.claudeStatusHook,
  };
}

const devOrigin =
  !app.isPackaged && process.env.ELECTRON_RENDERER_URL
    ? new URL(process.env.ELECTRON_RENDERER_URL).origin
    : null;
const requestPolicy: RequestPolicy = { devOrigin, allowDevTools: !app.isPackaged };
const isTrustedUrl = (url: string): boolean =>
  url.startsWith(`${APP_ORIGIN}/`) || (devOrigin !== null && url.startsWith(`${devOrigin}/`));

// ---------------------------------------------------------------------------------------------
// Sessions and hosts
// ---------------------------------------------------------------------------------------------
const loginShell = ((): string => {
  const fromDirectory = userInfo().shell;
  if (fromDirectory && existsSync(fromDirectory)) return fromDirectory;
  const fromEnv = process.env.SHELL;
  return fromEnv && existsSync(fromEnv) ? fromEnv : '/bin/zsh';
})();

const installedLocales = ((): Set<string> => {
  try {
    return new Set(readdirSync('/usr/share/locale'));
  } catch {
    return new Set<string>();
  }
})();

/** This app's daemon build id (hashes the daemon bundle once, on first use). */
let daemonBuildCache: string | null = null;
const daemonBuild = (): string =>
  (daemonBuildCache ??= daemonBuildId(
    app.getVersion(),
    resources.daemonScript,
    resources.daemonRuntime ?? process.execPath,
  ));

const sessions: SessionService = new SessionService({
  ensureDaemon: () =>
    ensureDaemon({
      execPath: resources.daemonRuntime ?? process.execPath,
      script: resources.daemonScript,
      home: layout.home,
      nativePath: nativeAddon,
      runAsNode: resources.daemonRuntime === null,
      packaged: app.isPackaged,
      build: daemonBuild(),
      connect: { clientName: `vterminal ${app.getVersion()}` },
    }),
  connectDaemon: () =>
    connectDaemon(layout.socket, { clientName: `vterminal ${app.getVersion()}` }),
  socketPath: layout.socket,
  sessionsDir: layout.sessionsDir,
  logger,
  events: {
    data: (contents, id, data) => {
      emitEvent(contents, 'sessions', 'data', id, data);
    },
    info: (info) => {
      const adjusted = ssh.adjustInfo(info);
      agents.events.info(adjusted);
      if (mainWindow) emitEvent(mainWindow.webContents, 'sessions', 'info', adjusted);
    },
    exit: (id, code, signal) => {
      ssh.connections.sessionExited(id);
      agents.events.exit(id);
      if (mainWindow) emitEvent(mainWindow.webContents, 'sessions', 'exit', id, code, signal);
    },
    activity: (id) => {
      ssh.connections.sessionActivity(id);
      agents.events.activity(id);
      if (mainWindow) emitEvent(mainWindow.webContents, 'sessions', 'activity', id);
    },
    bell: (id) => {
      agents.events.bell(id);
      if (mainWindow) emitEvent(mainWindow.webContents, 'sessions', 'bell', id);
    },
    signal: (id, signal) => {
      agents.events.signal(id, signal);
    },
    problem: (problem) => {
      if (mainWindow) emitEvent(mainWindow.webContents, 'sessions', 'problem', problem);
    },
  },
  hostFor,
  scrollback: () => settingsStore.values['terminal.scrollback'],
  restoreBanner: (savedAt) =>
    translator.t('terminal.restoredBanner', {
      time: new Intl.DateTimeFormat(translator.locale, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(savedAt),
    }),
  confirmServiceRestart: (reason) => askRestartService(mainWindow, translator.t, reason),
  expectedBuild: () => daemonBuild(),
  notify: (n) => notices.push(n),
  assertStartable: (args) => {
    assertStartable(stateStore.current.workspaces, args.id);
  },
});

const terminalEnvOptions: TerminalEnvOptions = {
  appVersion: app.getVersion(),
  fallbackLocale: posixLocaleFor(app.getPreferredSystemLanguages(), installedLocales),
  defaults: {
    HOME: userInfo().homedir,
    USER: userInfo().username,
    SHELL: loginShell,
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  },
};

const rootWatchers = new RootWatchers();

/** vtnative for best-effort lookups (memory footprint, a shell's folder); null without it. */
const optionalNative = (() => {
  let native: NativeApi | null | undefined;
  return (): NativeApi | null => {
    if (native === undefined) {
      try {
        native = loadNative(nativeAddon, { packaged: app.isPackaged });
      } catch {
        native = null;
      }
    }
    return native;
  };
})();

const appearance = createAppearanceRuntime({
  settings: () => settingsStore.values,
  translator: () => translator,
  window: () => mainWindow,
  daemonMemory: async () => {
    const stats = await (await sessions.connection()).request('stats', {});
    return { pid: stats.pid, rss: stats.rss };
  },
  footprint: (pid) => {
    const native = optionalNative();
    return native ? native.physFootprint(pid) : null;
  },
  background: (values) => windowBackground(values),
  logger,
});

const localHost = new LocalHost({
  launcher: sessions,
  terminalConfig: () => ({
    shell: settingsStore.values['terminal.shell'],
    shellIntegration: settingsStore.values['terminal.shellIntegration'],
  }),
  integrationDir: resources.shellIntegrationDir,
  loginShell,
  trashItem:
    seams.trashItem ??
    systemTrash(
      () => {
        const native = loadNative(nativeAddon, { packaged: app.isPackaged });
        return (path) => native.trashItem(path);
      },
      (path) => shell.trashItem(path),
      logger,
    ),
  fileMetadata: nativeFileMetadata(
    () => loadNative(nativeAddon, { packaged: app.isPackaged }),
    logger,
  ),
  baseEnv: () => process.env,
  envOptions: terminalEnvOptions,
});
// Copies keep xattrs/ACL/flags/dates and downloads are quarantined (vtnative, hosts/fileMetadata.ts).
try {
  const native = loadNative(nativeAddon, { packaged: app.isPackaged });
  installFileMetadata(native);
} catch (error) {
  logger.warn(
    'vtnative unavailable: copies lose extended attributes, downloads are not quarantined',
    error,
  );
}

// Replace swaps a lost connection interrupted are repaired through the host's next connection.
const swapJournal = new SwapJournal(
  join(layout.home, 'replace-journal.json'),
  logger,
  (hostId, outcome) => {
    notices.push(swapNotice(outcome, hostId.replace(/^ssh:/, '')));
  },
);
swapJournal.load();

// SSH workspaces (SPEC §7): system ssh, one ControlMaster per destination in a private dir.
const ssh: SshService = new SshService({
  origins: sessionOrigins,
  swaps: swapJournal,
  controlDir: prepareControlDirectory(layout.runDir, userInfo().uid),
  config: sshConfigLocation(process.env, userInfo().homedir),
  launcher: sessions,
  helperEnv: () => helperEnv(process.env),
  terminalEnv: () => buildTerminalEnv(process.env, terminalEnvOptions),
  workspaces: () => stateStore.current.workspaces,
  messages: () => ({
    missingDirectory: (path) => translator.t('ssh.terminal.missingRoot', { path }),
    runMissingFolder: (path) => translator.t('ssh.terminal.runMissingFolder', { path }),
    tmuxMissing: () => translator.t('ssh.terminal.tmuxMissing'),
  }),
  logger,
  onStatus: (status) => {
    if (mainWindow) emitEvent(mainWindow.webContents, 'ssh', 'status', status);
  },
});

// Which paths the renderer may make main touch (ARCHITECTURE.md "Path access").
const grants = new GrantStore(join(layout.home, 'grants.json'), logger);
grants.load();
const access = new PathAccess({
  workspaces: () => stateStore.current.workspaces,
  hostFor,
  localHostId: localHost.id,
  grants,
});

/** The Host of a workspace; shared by every service that touches a workspace's machine. */
function hostFor(workspaceId: string): Host {
  const workspace = stateStore.current.workspaces.find((w) => w.id === workspaceId);
  if (!workspace) throw new IpcError('unknown-workspace', `unknown workspace ${workspaceId}`);
  // A terminal-only workspace of recovered SSH sessions stays on their host.
  return workspace.kind !== 'local' && workspace.sshHost !== undefined
    ? ssh.hostFor(workspace)
    : localHost;
}

// ---------------------------------------------------------------------------------------------
// Theme, menu
// ---------------------------------------------------------------------------------------------
function applyNativeTheme(settings: Settings): void {
  nativeTheme.themeSource = settings['appearance.colorScheme'];
}

function windowBackground(settings: Settings): string {
  // Vibrancy shows through a transparent window background.
  if (settings['appearance.vibrancy']) return '#00000000';
  return themeForSettings(settings, nativeTheme.shouldUseDarkColors).ui.chrome;
}

function rebuildMenu(): void {
  const settings = settingsStore.values;
  const template = buildMenuTemplate({
    t: translator.t,
    keybindings: effectiveKeybindings(settings.keybindings),
    isPackaged: app.isPackaged,
    settings,
    runCommand,
    hiddenCommands: new Set([
      updates.status.state.kind === 'ready' ? 'app.checkForUpdates' : 'app.restartToUpdate',
    ]),
    setSetting: (key, value) => {
      settingsStore.set(key, value).catch((error: unknown) => {
        logger.error('could not update settings.json', error);
        notices.push({
          level: 'error',
          key: 'notices.saveFailed',
          params: { file: 'settings.json' },
          error: errorInfo(error),
        });
      });
    },
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function openSettingsFile(): Promise<void> {
  if (!existsSync(layout.settingsFile))
    await settingsStore.set('language', settingsStore.values.language);
  const problem = await shell.openPath(layout.settingsFile);
  if (problem)
    notices.push({
      level: 'error',
      key: 'notices.openFailed',
      params: { target: 'settings.json' },
      error: { code: 'open-failed', message: problem },
    });
}

/** Runs a command chosen in the menu: main-scope ones here, the rest in the renderer. */
function runCommand(commandId: string): void {
  const command = getCommand(commandId);
  if (!command) return;
  if (command.scope !== 'main') {
    if (mainWindow) emitEvent(mainWindow.webContents, 'app', 'command', commandId);
    return;
  }
  switch (commandId) {
    case 'app.quit':
      app.quit();
      break;
    case 'app.quitAndEndSessions':
      void quit('end');
      break;
    case 'app.openSettingsFile':
      void openSettingsFile();
      break;
    case 'app.checkForUpdates':
      updates.checkNow();
      break;
    case 'app.restartToUpdate':
      void updates.restart().catch((error: unknown) => {
        logger.error('restart to update failed', error);
      });
      break;
    case 'help.showLogs':
      void shell.openPath(layout.logsDir).then((problem) => {
        if (problem)
          notices.push({
            level: 'error',
            key: 'notices.openFailed',
            params: { target: layout.logsDir },
            error: { code: 'open-failed', message: problem },
          });
      });
      break;
    case 'app.toggleDevTools':
      if (!app.isPackaged) mainWindow?.webContents.toggleDevTools();
      break;
    case 'view.reloadWindow':
      void reloadWindow();
      break;
    default:
      logger.warn('unhandled main command', { commandId });
  }
}

// ---------------------------------------------------------------------------------------------
// Quit behaviour (SPEC §5): keep sessions (default) / ask / end all.
// ---------------------------------------------------------------------------------------------
/** A question on the way to quitting is open: a second ⌘Q must not ask it again. */
let quitAsking = false;

/** Running transfers would be cut short: the user is asked first, as before Reload Window. */
async function mayStopJobs(next: 'quit' | 'update'): Promise<boolean> {
  const running = explorer?.runningJobs() ?? 0;
  return running === 0 || (await askStopJobs(mainWindow, translator.t, running, next));
}

async function quit(force?: 'end'): Promise<void> {
  if (quitDecided || quitAsking) return;
  quitAsking = true;
  try {
    await askAndQuit(force);
  } finally {
    quitAsking = false;
  }
}

async function askAndQuit(force?: 'end'): Promise<void> {
  if (!(await mayStopJobs('quit'))) return;
  let choice: 'keep' | 'end' | 'cancel' =
    force ?? (settingsStore.values['sessions.onQuit'] === 'end' ? 'end' : 'keep');
  if (!force && settingsStore.values['sessions.onQuit'] === 'ask')
    choice = await askQuitBehaviour(mainWindow, translator.t);
  if (choice === 'cancel') return;
  quitDecided = true;
  await explorer?.stopAll();
  if (choice === 'end') {
    await sessions.endAll();
    await ssh.endAll();
  } else sessions.disconnect();
  stateStore.flushSync();
  app.quit();
}

/**
 * "Restart to Update" is a restart, not a quit: sessions keep running in the daemon whatever
 * `sessions.onQuit` says (nothing is asked, unless file transfers are running), the layout is
 * saved, then Squirrel.Mac quits, installs and starts the new version. An update installed on a
 * normal quit follows the quit setting as usual. Resolves false when the user keeps transferring.
 */
async function prepareUpdateRestart(): Promise<boolean> {
  if (quitDecided || quitAsking) return false;
  quitAsking = true;
  try {
    if (!(await mayStopJobs('update'))) return false;
  } finally {
    quitAsking = false;
  }
  quitDecided = true;
  await explorer?.stopAll();
  sessions.disconnect();
  stateStore.flushSync();
  settingsStore.flushSync();
  return true;
}

app.on('before-quit', (event) => {
  if (quitDecided) return;
  event.preventDefault();
  void quit();
});

app.on('will-quit', () => {
  updates.stop();
  ssh.dispose();
  agents.dispose();
  usage.dispose();
  stateStore.flushSync();
  settingsStore.flushSync();
  grants.dispose();
  settingsStore.dispose();
  editorServices?.dispose();
  explorer?.dispose();
  rootWatchers.dispose();
});

// ---------------------------------------------------------------------------------------------
// IPC services
// ---------------------------------------------------------------------------------------------
function requireWindow(): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed()) throw new IpcError('no-window', 'no window');
  return mainWindow;
}

/** SSH sessions: never report the local ssh process's cwd as the remote directory. */
function adjustAttach(result: OpenSessionResult): OpenSessionResult {
  return { ...result, attach: { ...result.attach, info: ssh.adjustInfo(result.attach.info) } };
}

let editorServices: EditorServices | null = null;
let explorer: ExplorerService | null = null;

function registerIpc(): void {
  const checkSender = createSenderCheck(
    (contents) => mainWindow?.webContents === contents,
    isTrustedUrl,
  );
  // Paths of files dropped from Finder, reported by the preload (see FilesBridge).
  ipcMain.on(FILES_GRANT_CHANNEL, (event, path: unknown) => {
    event.returnValue = null;
    if (!checkSender(event)) {
      logger.warn('rejected a file grant from an untrusted sender');
      return;
    }
    if (typeof path === 'string' && canonicalPathProblem(path) === null) access.grantLocal(path);
  });
  editorServices = registerEditorServices({
    hostFor,
    localHost,
    access,
    watchers: rootWatchers,
    backupsDir: layout.backupsDir,
    logger,
    checkSender,
    window: () => mainWindow,
    t: () => translator.t,
  });
  registerService(
    'app',
    {
      getInfo: () => ({
        version: app.getVersion(),
        isPackaged: app.isPackaged,
        home: layout.home,
        userHome: userInfo().homedir,
        systemLanguages: app.getPreferredSystemLanguages(),
        fullscreen: mainWindow?.isFullScreen() ?? false,
        darkAppearance: nativeTheme.shouldUseDarkColors,
      }),
      runCommand: (commandId) => {
        if (getCommand(commandId)?.scope !== 'main')
          throw new IpcError('invalid-arguments', `not a main command: ${commandId}`);
        runCommand(commandId);
        return null;
      },
      log: (level, message) => {
        logger[level](`renderer: ${message}`);
      },
      takeNotices: () =>
        notices.take((notice) => {
          if (mainWindow) emitEvent(mainWindow.webContents, 'app', 'notice', notice);
        }),
    },
    checkSender,
    logger,
  );
  registerService(
    'settings',
    {
      get: () => settingsStore.current,
      set: async (key, value) => {
        await settingsStore.set(key, value);
        return null;
      },
      reset: async (key) => {
        await settingsStore.reset(key);
        return null;
      },
    },
    checkSender,
    logger,
  );
  registerService(
    'state',
    {
      load: () => stateStore.current,
      save: (ui) => {
        stateStore.saveUi(ui);
        ssh.reconcile();
      },
    },
    checkSender,
    logger,
  );
  registerService(
    'sessions',
    {
      open: async (args) => adjustAttach(await sessions.open(args, requireWindow().webContents)),
      restart: async (args) =>
        adjustAttach(await sessions.restart(args, requireWindow().webContents)),
      kill: async (id) => {
        ssh.sessionClosed(id);
        agents.events.forget(id);
        return sessions.kill(id);
      },
      clear: (id) => sessions.clear(id),
      info: async (id) => ssh.adjustInfo(await sessions.info(id)),
      orphans: async (keep) =>
        (await sessions.orphans(keep)).map((info) => {
          const origin = ssh.isSshSession(info) ? ssh.originOf(info.id) : undefined;
          return {
            ...ssh.adjustInfo(info),
            remote: ssh.isSshSession(info),
            ...(origin ? { ssh: { host: origin.host, root: origin.root } } : {}),
          };
        }),
      write: (id, text, encoding) => {
        agents.events.input(id);
        sessions.write(id, text, encoding);
      },
      ack: (id, bytes) => {
        sessions.ack(id, bytes);
      },
      resize: (id, cols, rows) => {
        agents.events.input(id);
        sessions.resize(id, cols, rows);
      },
    },
    checkSender,
    logger,
  );
  registerService(
    'workspaces',
    {
      pickFolder: async () => {
        const result = await dialog.showOpenDialog(requireWindow(), {
          title: translator.t('workspaces.pickFolderTitle'),
          buttonLabel: translator.t('workspaces.pickFolderButton'),
          properties: ['openDirectory', 'createDirectory'],
        });
        return result.canceled ? null : (result.filePaths[0] ?? null);
      },
      revealInFinder: (path) => {
        if (!access.isLocalKnown(path))
          throw new IpcError('outside-workspace', `${path} is not inside a local workspace`);
        shell.showItemInFolder(path);
        return null;
      },
      takePendingFolders: () => {
        folderListener = true;
        return pendingFolders.splice(0);
      },
      inspectFolder: (path) => {
        // Canonical spelling and broad-root reason by identity (round 3 N13).
        return inspectLocalFolder(path, userInfo().homedir);
      },
      browseTerminalFolder: (workspaceId, sessionId, path, allowBroad) =>
        browseTerminalFolder(
          {
            workspaces: () => stateStore.current.workspaces,
            runningPid: async (id) => {
              try {
                const info = await sessions.info(id);
                return info.status === 'running' ? info.pid : null;
              } catch {
                return null;
              }
            },
            processCwd: (pid) => {
              try {
                return optionalNative()?.processCwd(pid) ?? null;
              } catch {
                return null;
              }
            },
            inspect: (folder) => inspectLocalFolder(folder, userInfo().homedir),
            setTerminalFolder: (id, folder) => {
              access.setTerminalFolder(id, folder);
            },
          },
          workspaceId,
          sessionId,
          path,
          allowBroad,
        ),
    },
    checkSender,
    logger,
  );
  registerService(
    'ssh',
    {
      listHosts: () => ssh.listHosts(),
      statuses: () => ssh.statuses(),
      connect: (target) => ssh.connect(target),
      disconnect: (target) => ssh.disconnect(target),
      home: (target) => ssh.home(target),
      folders: (target, path) => ssh.folders(target, path),
      inspect: (target, path) => ssh.inspect(target, path),
      resolveFolder: (target, path) => ssh.resolveFolder(target, path),
      tmuxAvailable: (target) => ssh.tmuxAvailable(target),
    },
    checkSender,
    logger,
  );
  registerService(
    'dialogs',
    {
      confirm: (request) => confirmDialog(requireWindow(), translator.t, request),
      clipboardWrite: (request) => askClipboardWrite(requireWindow(), translator.t, request),
    },
    checkSender,
    logger,
  );
  registerService(
    'menus',
    { popup: (items) => popupContextMenu(requireWindow(), items) },
    checkSender,
    logger,
  );
  explorer = registerExplorer({
    window: () => mainWindow,
    t: () => translator.t,
    hostFor,
    watchers: rootWatchers,
    localFs: localHost.fs,
    stateStore,
    access,
    confirmTrash: () => settingsStore.values['explorer.confirmTrash'],
    checkSender,
    logger,
  });
  registerService('agents', agents.ipc, checkSender, logger);
  registerService('appearance', appearance.ipc, checkSender, logger);
  registerService(
    'updates',
    {
      status: () => updates.status,
      check: () => updates.checkNow(),
      restart: async () => {
        await updates.restart();
        return null;
      },
    },
    checkSender,
    logger,
  );
  registerService(
    'usage',
    {
      summary: () => usage.summary(),
      refresh: () => usage.refresh(),
      watch: (visible) => {
        usage.setVisible(visible);
      },
      bridgeStatus: () => bridgeStatus(bridgePaths()),
      bridgeInstall: async () => {
        const result = await installBridge(bridgePaths());
        usage.settingsChanged();
        return result;
      },
      bridgeUninstall: async () => {
        const result = await uninstallBridge(bridgePaths());
        usage.settingsChanged();
        return result;
      },
    },
    checkSender,
    logger,
  );
  registerService(
    'system',
    {
      readClipboard: () => clipboard.readText(),
      writeClipboard: (text) => {
        clipboard.writeText(text).catch((error: unknown) => {
          logger.error('clipboard write failed', error);
        });
      },
      openExternal: async (url) => {
        if (!isExternalUrlAllowed(url))
          throw new IpcError('invalid-arguments', 'only http(s) and mailto links can be opened');
        await shell.openExternal(url, { activate: true });
        return null;
      },
    },
    checkSender,
    logger,
  );
}

// ---------------------------------------------------------------------------------------------
// Window
// ---------------------------------------------------------------------------------------------
function openFolder(path: string): void {
  if (mainWindow && folderListener) {
    emitEvent(mainWindow.webContents, 'workspaces', 'openFolder', path);
  } else {
    pendingFolders.push(path);
  }
}

/**
 * View › Reload Window. The renderer saves its state on unload; sessions live in the daemon and
 * are re-attached. Running explorer transfers would lose their progress, conflict questions and
 * results with the page (review round 3, N21): the user is asked first — stop them (each rolls
 * back what it had not finished) and reload, or keep transferring.
 */
async function reloadWindow(): Promise<void> {
  const window = mainWindow;
  if (!window) return;
  const running = explorer?.runningJobs() ?? 0;
  if (running > 0 && !(await askStopJobs(window, translator.t, running, 'reload'))) return;
  explorer?.cancelAll();
  if (!window.isDestroyed()) window.webContents.reload();
}

function createWindow(): void {
  const window = createMainWindow({
    preload: resources.preloadScript,
    saved: stateStore.current.window,
    backgroundColor: windowBackground(settingsStore.values),
    allowDevTools: !app.isPackaged,
    hidden: seams.hiddenWindow,
    onWindowState: (state) => {
      stateStore.saveWindow(state);
    },
  });
  mainWindow = window;
  appearance.applyWindow(window, settingsStore.values);
  window.on('focus', () => {
    agents.setWindowFocused(true);
  });
  window.on('blur', () => {
    agents.setWindowFocused(false);
  });
  window.once('ready-to-show', () => {
    if (!seams.hiddenWindow) window.show();
    logger.info('window shown', { ms: Math.round(performance.now() - startedAt) });
  });
  window.on('close', (event) => {
    // Single-window app: closing the window quits (sessions follow the quit setting).
    if (!quitDecided) {
      event.preventDefault();
      app.quit();
    }
  });
  window.on('closed', () => {
    mainWindow = null;
    usage.setVisible(false);
  });
  // A reloaded or crashed renderer subscribes again once its status item shows.
  window.webContents.on('did-start-loading', () => {
    usage.setVisible(false);
  });
  window.webContents.on('render-process-gone', () => {
    usage.setVisible(false);
  });
  window.on('enter-full-screen', () => {
    emitEvent(window.webContents, 'app', 'fullscreen', true);
  });
  window.on('leave-full-screen', () => {
    emitEvent(window.webContents, 'app', 'fullscreen', false);
  });
  const contents = window.webContents;
  contents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      // Explorer transfers belong to the page: stopped (and rolled back), never left orphaned.
      if ((explorer?.runningJobs() ?? 0) > 0) {
        logger.warn('page reloads: stopping explorer transfers', {
          count: explorer?.runningJobs(),
        });
        explorer?.cancelAll();
      }
      folderListener = false;
      sessions.detachContents(contents);
      notices.pause();
    }
  });
  contents.on('render-process-gone', (_event, details) => {
    logger.error('renderer process gone', details);
    sessions.detachContents(contents);
    notices.pause();
  });
  void window.loadURL(devOrigin ? (process.env.ELECTRON_RENDERER_URL as string) : APP_ENTRY_URL);
}

app.on('second-instance', (_event, argv, cwd) => {
  if (mainWindow && !seams.hiddenWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
  const folder = folderArgument(argv, cwd);
  if (folder) openFolder(folder);
});

app.on('open-file', (event, path) => {
  event.preventDefault();
  try {
    if (statSync(path).isDirectory()) openFolder(realpathSync(path));
  } catch (error) {
    logger.warn('open-file: not a folder', { path, error: String(error) });
  }
});

{
  const folder = folderArgument(process.argv, process.cwd());
  if (folder) pendingFolders.push(folder);
}

void app.whenReady().then(() => {
  logger.info('app ready', {
    ms: Math.round(performance.now() - startedAt),
    home: layout.home,
    packaged: app.isPackaged,
  });
  installSecurityHandlers(requestPolicy, logger);
  // Existing installs of the status line bridge get the current hook without toggling it.
  void refreshInstalledHook(bridgePaths());
  serveAppProtocol(resources.rendererDir, logger);
  applyNativeTheme(settingsStore.values);
  registerIpc();
  rebuildMenu();
  settingsStore.watch();
  settingsStore.onChange((snapshot) => {
    const previous = lastSettings;
    lastSettings = snapshot.values;
    agents.settingsChanged(previous, snapshot.values);
    if (previous['updates.automatic'] !== snapshot.values['updates.automatic'])
      updates.settingChanged();
    if (
      (['usage.enabled', 'usage.claude', 'usage.codex'] as const).some(
        (key) => previous[key] !== snapshot.values[key],
      )
    )
      usage.settingsChanged();
    appearance.settingsChanged(mainWindow, previous, snapshot.values);
    translator = createTranslatorFor(snapshot.values);
    applyNativeTheme(snapshot.values);
    rebuildMenu();
    if (mainWindow) {
      mainWindow.setBackgroundColor(windowBackground(snapshot.values));
      emitEvent(mainWindow.webContents, 'settings', 'changed', snapshot);
    }
  });
  nativeTheme.on('updated', () => {
    if (!mainWindow) return;
    mainWindow.setBackgroundColor(windowBackground(settingsStore.values));
    emitEvent(mainWindow.webContents, 'app', 'appearance', nativeTheme.shouldUseDarkColors);
  });
  createWindow();
  ssh.start();
  // Start (or connect to) the session daemon while the renderer loads.
  sessions.connection().catch((error: unknown) => {
    logger.error('initial session service connection failed', error);
  });
  updates.start();
  powerMonitor.on('resume', () => {
    updates.resumed();
  });
});
