import type { ContextMenuItem } from '@shared/ipc/services/menus';
import { bridge, call } from '../ipc';
import { useT } from '../i18n';
import { logWarning } from '../workbench/report';
import { IconButton } from './Button';
import './toolbar.css';

export interface OverflowAction {
  readonly id: string;
  readonly label: string;
  /** Shown with a check mark (a toggle or the selected one of a choice). */
  readonly checked?: boolean;
  readonly enabled?: boolean;
  /** Purely informational line (e.g. image dimensions): shown dimmed, not clickable. */
  readonly info?: boolean;
  readonly run?: () => void;
}

/**
 * "…" button of a pane toolbar. It only appears in narrow panes (container query in
 * toolbar.css), where the toolbar's secondary controls — marked `data-overflow="narrow"` — are
 * hidden; it offers exactly those as a native menu.
 */
export function ToolbarOverflow({
  actions,
}: {
  readonly actions: readonly OverflowAction[];
}): React.JSX.Element | null {
  const t = useT();
  if (actions.length === 0) return null;
  const open = async (): Promise<void> => {
    const items: ContextMenuItem[] = actions.map((action) => ({
      id: action.id,
      label: action.label,
      ...(action.checked !== undefined
        ? { type: 'checkbox' as const, checked: action.checked }
        : {}),
      ...(action.info || action.enabled === false ? { enabled: false } : {}),
    }));
    const choice = await call(bridge.menus.popup(items)).catch((error: unknown) => {
      logWarning('toolbar menu failed', error);
      return null;
    });
    actions.find((action) => action.id === choice)?.run?.();
  };
  return (
    <IconButton
      size="sm"
      icon="more"
      className="toolbar-more"
      label={t('common.moreActions')}
      onClick={() => {
        void open();
      }}
    />
  );
}
