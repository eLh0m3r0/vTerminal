import { useEffect, useState } from 'react';
import { useT } from '../../i18n';
import type { TerminalController, TerminalView } from './controller';

/** Controllers whose marker was shown: once per terminal and app run, not on every tab switch. */
const shown = new WeakSet<TerminalController>();

const VISIBLE_MS = 4000;

/**
 * Restore is explicit (SPEC §14 P0, UX review 2 B10): after a relaunch every terminal says for
 * a moment whether its session was still running and got reattached, or was restored from a
 * snapshot because its process had ended (reboot). It fades away by itself.
 */
export function RestoreMarker({
  controller,
  view,
  recovered,
}: {
  readonly controller: TerminalController;
  readonly view: TerminalView;
  /** The terminal is in the "Recovered sessions" workspace (it was in no layout). */
  readonly recovered: boolean;
}): React.JSX.Element | null {
  const t = useT();
  const kind =
    view.phase !== 'live' || view.exit !== null
      ? null
      : view.origin === 'existing'
        ? recovered
          ? 'recovered'
          : 'reattached'
        : view.origin === 'restored'
          ? 'restored'
          : null;
  const [visible, setVisible] = useState(() => kind !== null && !shown.has(controller));
  if (kind !== null && !shown.has(controller) && !visible) setVisible(true);
  useEffect(() => {
    if (!visible) return undefined;
    shown.add(controller);
    const timer = window.setTimeout(() => {
      setVisible(false);
    }, VISIBLE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [visible, controller]);
  if (!visible || kind === null) return null;
  return (
    <div className={`restore-marker restore-marker--${kind}`} role="status" data-restore={kind}>
      <span className="restore-marker__dot" aria-hidden="true" />
      {t(`terminal.restore.${kind}`)}
    </div>
  );
}
