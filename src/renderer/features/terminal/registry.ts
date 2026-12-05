/**
 * Owns all TerminalControllers (one per terminal item, keyed by session id) and routes the
 * session events from main to them. Controllers are created lazily the first time a terminal is
 * shown — hidden, never-shown terminals cost nothing in the renderer while the daemon keeps them.
 * The controller and xterm.js are the lazily loaded `terminalEngine` (./engine.ts).
 */
import { errorMessageKey } from '@shared/errors';
import type { PaneItemOf } from '@shared/items';
import { allItems } from '@shared/layout';
import { bridge, call } from '../../ipc';
import { markBell, markUnread, setSessionInfo } from '../../store/sessions';
import { useSettings } from '../../store/settings';
import { t } from '../../i18n';
import { pushToast } from '../../store/ui';
import { locateItem, replaceItemProps, useWorkspaces } from '../../store/workspace';
import { logWarning, reportError } from '../../workbench/report';
import type * as Engine from './controller';
import type { TerminalBinding, TerminalController } from './controller';
import { moduleLoader } from './engine';
import { ExistenceCache } from './pathLinks';
import { pasteIntoTerminal, requestClipboardWrite } from './paste';
import { userMessage } from '../../workbench/errors';
import { sessionAttached, sessionLaunch } from '../savedCommands/sessionRuns';

export const terminalEngine = moduleLoader(
  () => import('./controller'),
  (error) => {
    logWarning('cannot load the terminal', error);
  },
);

const controllers = new Map<string, TerminalController>();
/** Session ids currently on screen (their output is never "unread"). */
const visibleSessions = new Set<string>();

export interface TerminalCallbacks {
  readonly openPath: (
    itemId: string,
    path: string,
    line: number | undefined,
    column: number | undefined,
  ) => void;
  readonly closeItem: (itemId: string) => void;
  readonly home: () => string;
}

let callbacks: TerminalCallbacks | null = null;

function loadedEngine(): typeof Engine {
  const engine = terminalEngine.current();
  if (!engine) throw new Error('the terminal engine is not loaded');
  return engine;
}

function bindingOf(item: PaneItemOf<'terminal'>, workspaceId: string): TerminalBinding {
  const { sessionId, cwd, recovered } = item.props;
  return {
    sessionId,
    workspaceId,
    cwd,
    restartable: recovered?.remote !== true || recovered.host !== undefined,
  };
}

function currentOptions(engine: typeof Engine): ReturnType<typeof Engine.terminalOptions> {
  const { values, theme } = useSettings.getState();
  return engine.terminalOptions(values, theme, useWorkspaces.getState().terminalZoom);
}

/** Only once `terminalEngine` is ready (TerminalView waits for it). */
export function getController(
  item: PaneItemOf<'terminal'>,
  workspaceId: string,
): TerminalController {
  const { sessionId } = item.props;
  const existing = controllers.get(sessionId);
  if (existing) {
    existing.rebind(bindingOf(item, workspaceId));
    return existing;
  }
  const hooks = callbacks;
  if (!hooks) throw new Error('terminal callbacks not installed');
  const engine = loadedEngine();
  const existence = new ExistenceCache((paths) =>
    call(bridge.documents.filesExist(locateItem(item.id)?.workspace.id ?? workspaceId, [...paths])),
  );
  const controller = new engine.TerminalController(
    bindingOf(item, workspaceId),
    currentOptions(engine),
    useSettings.getState().values['terminal.gpuAcceleration'],
    {
      openPath: (path, line, column) => {
        // Main confirms it is a regular file and lets the editor open it (also outside the root).
        const owner = locateItem(item.id)?.workspace.id ?? workspaceId;
        call(bridge.documents.openLink(owner, path)).then(
          (isFile) => {
            if (isFile) hooks.openPath(item.id, path, line, column);
          },
          (error: unknown) => {
            reportError('notices.openFailed', { target: path, message: userMessage(error) }, error);
          },
        );
      },
      closeOnCleanExit: () => {
        // A saved command's terminal stays: its output is what the user ran it for (§4.2).
        const current = locateItem(item.id)?.item;
        if (current?.type === 'terminal' && current.props.savedCommand) return;
        if (useSettings.getState().values['terminal.closeOnCleanExit']) hooks.closeItem(item.id);
      },
      home: hooks.home,
      cwd: () => {
        const location = locateItem(item.id);
        return location?.item.type === 'terminal' ? location.item.props.cwd : item.props.cwd;
      },
      filesExist: (paths) => existence.exists(paths),
      paste: (text) => {
        void pasteIntoTerminal(controller, text);
      },
      clipboardWrite: (text) => requestClipboardWrite(text),
      run: (mode) => sessionLaunch(item, mode),
      attached: () => {
        sessionAttached(sessionId);
      },
    },
  );
  controllers.set(sessionId, controller);
  return controller;
}

export function findController(sessionId: string): TerminalController | undefined {
  return controllers.get(sessionId);
}

export function disposeController(sessionId: string): void {
  controllers.get(sessionId)?.dispose();
  controllers.delete(sessionId);
  visibleSessions.delete(sessionId);
}

export function setSessionVisible(sessionId: string, visible: boolean): void {
  if (visible) visibleSessions.add(sessionId);
  else visibleSessions.delete(sessionId);
}

/** Wires session events and live settings into the controllers. Call once at startup. */
export function installTerminalRuntime(next: TerminalCallbacks): void {
  callbacks = next;
  bridge.sessions.on('data', (id, data) => {
    controllers.get(id)?.receive(data);
  });
  bridge.sessions.on('info', (info) => {
    setSessionInfo(info);
    // Remember the cwd in the layout so a reboot restore starts in the right place.
    const cwd = info.cwd;
    if (!cwd) return;
    for (const workspace of useWorkspaces.getState().workspaces) {
      for (const tab of workspace.tabs) {
        for (const item of allItems(tab.layout)) {
          if (
            item.type !== 'terminal' ||
            item.props.sessionId !== info.id ||
            item.props.cwd === cwd
          )
            continue;
          replaceItemProps(item.id, (current) =>
            current.type === 'terminal'
              ? { ...current, props: { ...current.props, cwd } }
              : current,
          );
        }
      }
    }
  });
  bridge.sessions.on('exit', (id, code, signal) => {
    controllers.get(id)?.exited(code, signal);
  });
  bridge.sessions.on('activity', (id) => {
    if (!visibleSessions.has(id)) markUnread(id);
  });
  bridge.sessions.on('bell', (id) => {
    if (!visibleSessions.has(id) || !document.hasFocus()) markBell(id);
  });
  bridge.sessions.on('problem', (problem) => {
    const keys = {
      mismatch: 'sessions.service.mismatch',
      unavailable: 'sessions.service.unavailable',
      lost: 'sessions.service.lost',
    } as const;
    pushToast({
      id: `session-service-${problem.kind}`,
      level: problem.kind === 'lost' ? 'warning' : 'error',
      key: keys[problem.kind],
      // The kind says what happened, a known code why; the raw reason (English) is detail only.
      params: { message: t(errorMessageKey(problem.code)) },
      detail: problem.message,
    });
    if (problem.kind === 'lost') {
      // The daemon went away (crash or killed): re-attach once, which starts a new daemon and
      // restores the sessions from their snapshots. Connect failures are not retried in a loop.
      for (const controller of controllers.values()) void controller.attach('open');
    }
  });

  const applyAll = (): void => {
    // No controller yet: the engine may still be loading.
    if (controllers.size === 0) return;
    const options = currentOptions(loadedEngine());
    const gpu = useSettings.getState().values['terminal.gpuAcceleration'];
    for (const controller of controllers.values()) controller.applyOptions(options, gpu);
  };
  useSettings.subscribe((state, previous) => {
    if (state.values !== previous.values || state.theme !== previous.theme) applyAll();
  });
  useWorkspaces.subscribe((state, previous) => {
    if (state.terminalZoom !== previous.terminalZoom) applyAll();
  });
}
