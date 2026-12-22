import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Button } from '../../components/Button';
import { useT } from '../../i18n';
import type { ItemViewProps } from '../../items/registry';
import { useSettings } from '../../store/settings';
import { useUi } from '../../store/ui';
import { closeItem } from '../../workbench/actions';
import { remoteExitChunk } from '../ssh/remoteExitChunk';
import { ExitOverlay } from './ExitOverlay';
import { FindBar } from './FindBar';
import { openMenus } from '../../workbench/contextMenus';
import { RestoreMarker } from './RestoreMarker';
import { getController, setSessionVisible, terminalEngine } from './registry';
import { errorDetail, userMessage } from '../../workbench/errors';
import './terminal.css';

/**
 * Until the terminal engine (xterm.js) is loaded — normally it already is when the first
 * terminal renders, see ./engine.ts — the item shows what it shows while attaching.
 */
export function TerminalView(props: ItemViewProps<'terminal'>): React.JSX.Element {
  const t = useT();
  const status = useSyncExternalStore(terminalEngine.subscribe, terminalEngine.status);
  useEffect(() => {
    if (status === 'loading') void terminalEngine.load();
  }, [status]);
  if (status === 'ready') return <LiveTerminalView {...props} />;
  const failure = terminalEngine.error();
  return (
    <div className="terminal-item" data-phase={status === 'failed' ? 'failed' : 'attaching'}>
      {status === 'loading' ? (
        <div className="terminal-item__status" role="status">
          {t('terminal.starting')}
        </div>
      ) : (
        <StartFailure
          error={userMessage(failure)}
          detail={errorDetail(failure)}
          onRetry={() => {
            void terminalEngine.load();
          }}
          itemId={props.item.id}
        />
      )}
    </div>
  );
}

function StartFailure({
  error,
  detail,
  onRetry,
  itemId,
}: {
  readonly error: string;
  readonly detail: string | null;
  /** Absent for a session that is never started again (a recovered SSH one of unknown host). */
  readonly onRetry?: (() => void) | undefined;
  readonly itemId: string;
}): React.JSX.Element {
  const t = useT();
  return (
    <div className="terminal-item__failure" role="alert">
      <p>
        {onRetry
          ? t('terminal.startFailed', { message: error })
          : t('sessions.recovered.remoteEnded')}
      </p>
      {detail && onRetry && <p className="terminal-item__detail">{detail}</p>}
      <div className="terminal-item__actions">
        {onRetry && (
          <Button variant="primary" icon="restart" onClick={onRetry}>
            {t('terminal.exit.restart')}
          </Button>
        )}
        <Button
          variant={onRetry ? undefined : 'primary'}
          onClick={() => {
            void closeItem(itemId, true);
          }}
        >
          {t('terminal.exit.close')}
        </Button>
      </div>
    </div>
  );
}

function LiveTerminalView({
  item,
  workspace,
  visible,
  focused,
}: ItemViewProps<'terminal'>): React.JSX.Element {
  const t = useT();
  const hostRef = useRef<HTMLDivElement>(null);
  const controller = getController(item, workspace.id);
  const view = useSyncExternalStore(controller.subscribe, controller.getView);
  const findOpen = useUi((state) => item.id in state.finds);
  const copyOnSelect = useSettings((state) => state.values['terminal.copyOnSelect']);

  const restart = useCallback(() => {
    controller.restart();
  }, [controller]);
  // A recovered SSH session of unknown host is never started again (here or as a local shell in
  // its place): the terminal offers Close only and says why.
  const remoteRecovered = !controller.restartable;

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    controller.mount(host);
    return () => {
      controller.unmount(host);
    };
  }, [controller]);

  useEffect(() => {
    controller.setVisible(visible);
    setSessionVisible(item.props.sessionId, visible);
    return () => {
      // Unmounted (tab switch, item moved): hidden — this releases its WebGL context too.
      controller.setVisible(false);
      setSessionVisible(item.props.sessionId, false);
    };
  }, [controller, visible, item.props.sessionId]);

  useEffect(() => {
    // Never steal focus from a text field the user is typing in (inline rename, find, …).
    const active = document.activeElement;
    const typing =
      active instanceof HTMLInputElement ||
      (active instanceof HTMLTextAreaElement && !active.closest('[data-terminal]'));
    if (visible && focused && !findOpen && !typing) controller.focus();
  }, [controller, visible, focused, findOpen]);

  useEffect(() => {
    if (!copyOnSelect) return undefined;
    const subscription = controller.onSelectionChange(() => {
      if (controller.hasSelection) controller.copySelection();
    });
    return () => {
      subscription.dispose();
    };
  }, [controller, copyOnSelect]);

  return (
    <div
      className="terminal-item"
      data-phase={view.phase}
      data-exited={view.exit ? 'true' : undefined}
    >
      <div
        ref={hostRef}
        className="terminal-item__host"
        onContextMenu={(event) => {
          event.preventDefault();
          void openMenus().then((menus) => menus.showTerminalMenu(controller));
        }}
      />
      {findOpen && <FindBar itemId={item.id} controller={controller} />}
      {!findOpen && (
        <RestoreMarker
          controller={controller}
          view={view}
          recovered={workspace.kind === 'sessions'}
        />
      )}
      {view.phase === 'attaching' && view.origin === null && (
        <div className="terminal-item__status" role="status">
          {t('terminal.starting')}
        </div>
      )}
      {view.droppedInput !== null && (
        <div className="input-dropped" role="status" data-input-dropped={view.droppedInput}>
          <span className="input-dropped__dot" aria-hidden="true" />
          {t('terminal.inputDropped', { count: view.droppedInput })}
        </div>
      )}
      {view.phase === 'failed' && (
        <StartFailure
          error={view.error ?? ''}
          detail={view.errorDetail}
          onRetry={
            remoteRecovered
              ? undefined
              : () => {
                  void controller.attach('open');
                }
          }
          itemId={item.id}
        />
      )}
      {view.phase === 'live' && view.exit && workspace.sshHost !== undefined && (
        <remoteExitChunk.Component
          key={`${view.exit.code ?? ''}:${view.exit.signal ?? ''}`}
          sessionId={item.props.sessionId}
          host={workspace.sshHost}
          exit={view.exit}
          reason={controller.lastOutputLine()}
          savedCommand={item.props.savedCommand !== undefined}
          onReconnect={restart}
          onClose={() => {
            void closeItem(item.id, true);
          }}
        />
      )}
      {view.phase === 'live' && view.exit && workspace.sshHost === undefined && (
        <ExitOverlay
          exit={view.exit}
          onRestart={remoteRecovered ? undefined : restart}
          note={remoteRecovered ? t('sessions.recovered.remoteEnded') : undefined}
          onClose={() => {
            void closeItem(item.id, true);
          }}
        />
      )}
    </div>
  );
}
