import { Icon, type IconName } from '../../components/Icon';
import './editor.css';

export interface ItemMessageProps {
  readonly icon: IconName;
  readonly title: string;
  readonly body?: string;
  /** Secondary, technical detail (a raw error message). */
  readonly detail?: string;
  readonly tone?: 'neutral' | 'danger';
  /** Busy indicator instead of a static message (loading states). */
  readonly busy?: boolean;
  readonly children?: React.ReactNode;
}

/** Centered state message of a file item: loading, empty, error, unsupported content. */
export function ItemMessage({
  icon,
  title,
  body,
  detail,
  tone = 'neutral',
  busy = false,
  children,
}: ItemMessageProps): React.JSX.Element {
  return (
    <div
      className={`item-message item-message--${tone}`}
      role={tone === 'danger' ? 'alert' : 'status'}
      aria-busy={busy || undefined}
    >
      <Icon name={icon} size={26} className="item-message__icon" />
      <h2 className="item-message__title">{title}</h2>
      {body !== undefined && <p className="item-message__body">{body}</p>}
      {detail !== undefined && <p className="item-message__detail">{detail}</p>}
      {children && <div className="item-message__actions">{children}</div>}
    </div>
  );
}

export interface BannerAction {
  readonly label: string;
  readonly onClick: () => void;
  readonly primary?: boolean;
}

/** Strip above an item's content (external change, deleted file, restored buffer…). */
export function Banner({
  tone,
  message,
  actions,
}: {
  readonly tone: 'info' | 'warning' | 'danger';
  readonly message: string;
  readonly actions: readonly BannerAction[];
}): React.JSX.Element {
  return (
    <div className={`item-banner item-banner--${tone}`} role={tone === 'info' ? 'status' : 'alert'}>
      <Icon name={tone === 'info' ? 'info' : 'warning'} size={14} className="item-banner__icon" />
      <span className="item-banner__message">{message}</span>
      <span className="item-banner__actions">
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            className={`item-banner__action${action.primary ? ' item-banner__action--primary' : ''}`}
            onClick={action.onClick}
          >
            {action.label}
          </button>
        ))}
      </span>
    </div>
  );
}
