import { useT } from '../i18n';
import { Icon, type IconName } from './Icon';
import './item-placeholder.css';

export interface ItemPlaceholderProps {
  readonly icon: IconName;
  /** Localised name of the item type. */
  readonly typeName: string;
  /** What this item would show (a path, a query…), displayed verbatim. */
  readonly subject?: string;
  readonly children?: React.ReactNode;
}

/** Shown by item types whose full implementation lands in a later milestone. */
export function ItemPlaceholder({
  icon,
  typeName,
  subject,
  children,
}: ItemPlaceholderProps): React.JSX.Element {
  const t = useT();
  return (
    <div className="item-placeholder" role="status">
      <Icon name={icon} size={28} className="item-placeholder__icon" />
      <h2 className="item-placeholder__heading">
        {t('items.placeholder.heading', { type: typeName })}
      </h2>
      {subject !== undefined && <p className="item-placeholder__subject">{subject}</p>}
      <p className="item-placeholder__body">{t('items.placeholder.body')}</p>
      {children}
    </div>
  );
}
