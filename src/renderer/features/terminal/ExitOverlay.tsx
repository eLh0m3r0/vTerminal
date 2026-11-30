import { formatKeybinding } from '@shared/commands/keybinding';
import { Button } from '../../components/Button';
import { useT } from '../../i18n';
import { keybindingFor } from '../../commands/registry';

export interface ExitOverlayProps {
  readonly exit: { readonly code: number | null; readonly signal: number | null };
  /** Absent when the session cannot be started again here (a recovered SSH session). */
  readonly onRestart?: (() => void) | undefined;
  readonly onClose: () => void;
  /** Why there is no Restart, shown under the exit status. */
  readonly note?: string | undefined;
}

export function ExitOverlay({
  exit,
  onRestart,
  onClose,
  note,
}: ExitOverlayProps): React.JSX.Element {
  const t = useT();
  const message =
    exit.signal !== null && exit.signal !== 0
      ? t('terminal.exit.signal', { signal: exit.signal })
      : exit.code !== null
        ? t('terminal.exit.code', { code: exit.code })
        : t('terminal.exit.unknown');
  const restartKey = keybindingFor('terminal.restart');
  const closeKey = keybindingFor('item.close');
  return (
    <div
      className={`exit-overlay${note !== undefined ? ' exit-overlay--note' : ''}`}
      role="status"
      data-exit-code={exit.code ?? undefined}
    >
      <span
        className={`exit-overlay__dot${exit.code === 0 ? ' exit-overlay__dot--ok' : ''}`}
        aria-hidden="true"
      />
      <span className="exit-overlay__message">
        {message}
        {note !== undefined && <span className="exit-overlay__note">{note}</span>}
      </span>
      {onRestart && (
        <Button variant="primary" icon="restart" onClick={onRestart}>
          {t('terminal.exit.restart')}
          {restartKey && <kbd className="exit-overlay__key">{formatKeybinding(restartKey)}</kbd>}
        </Button>
      )}
      <Button variant={onRestart ? undefined : 'primary'} onClick={onClose}>
        {t('terminal.exit.close')}
        {closeKey && <kbd className="exit-overlay__key">{formatKeybinding(closeKey)}</kbd>}
      </Button>
    </div>
  );
}
